//! nyx-fetch: downloads one https URL to a file, for the nyx-media Rune plugin.
//!
//! Why it exists: some networks cut the TLS handshake by the server name the client sends in the clear (SNI).
//! reAPI's artifact CDN is one such name. A client that speaks TLS Encrypted Client Hello (ECH) sends only the
//! CDN's public name in the clear and the real one encrypted, which is how Firefox gets through. Windows' curl,
//! Node and Rune's Http service have no ECH, so the plugin ships this small client.
//!
//! What it does, and nothing more:
//! - looks up the host's HTTPS DNS record over DNS-over-HTTPS (Cloudflare's resolver) to read its ECH config;
//! - connects with TLS 1.3 + ECH when there is one (plain TLS otherwise), verifying the certificate against the
//!   Windows trust store, exactly as a browser would. There is no option to turn verification off;
//! - sends a bare GET (no cookies, no Authorization, no credential of any kind), follows https redirects only;
//! - writes the body to `<file>.<pid>.part` and renames it into place, removing the part file on any failure.
//!
//! Usage: nyx-fetch [--max-time SECONDS] [--no-ech] -o FILE URL
//! On success stdout is one line: `<http status> <bytes> <content type or -> <ech: accepted|off>`.
//! Exit codes follow curl's where they overlap, so the plugin explains both the same way:
//! 2 usage, 6 name not resolved, 7 connect failed, 22 HTTP error, 23 write failed, 28 timeout, 63 too large,
//! 35 TLS handshake failed, 47 too many redirects, 56 receive failed, 60 certificate not trusted.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use rustls::client::{EchConfig, EchMode, EchStatus};
use rustls::crypto::aws_lc_rs;
use rustls::pki_types::{EchConfigListBytes, ServerName};
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};

// (host, path prefix). Tried in order; a resolver that is cut or slow is skipped, never fatal.
const DOH_RESOLVERS: [(&str, &str); 2] = [("cloudflare-dns.com", "/dns-query"), ("dns.google", "/resolve")];
const USER_AGENT: &str = "nyx-fetch/0.1";
const MAX_REDIRECTS: usize = 5;
const MAX_HEADER_BYTES: usize = 64 * 1024;
// The largest body saved (2 GiB), like curl's --max-filesize in the plugin; a bigger one fails with code 63.
const MAX_BODY_BYTES: u64 = 2 * 1024 * 1024 * 1024;
// The longest chunk-size line read before giving up on a malformed chunked body.
const MAX_CHUNK_LINE: u64 = 1024;
// DNS-over-HTTPS gets its own short budget: a network that drops those queries must not eat the download's time.
const DOH_BUDGET: Duration = Duration::from_secs(5);
// A part file left behind by a process the host killed is removed once it is this old (max-time is 45 min at most).
const PART_STALE_AFTER: Duration = Duration::from_secs(2 * 60 * 60);

struct Fail {
    code: u8,
    msg: String,
}

fn fail<T>(code: u8, msg: impl Into<String>) -> Result<T, Fail> {
    Err(Fail { code, msg: msg.into() })
}

struct Url {
    host: String,
    port: u16,
    path: String,
}

fn parse_url(text: &str) -> Result<Url, Fail> {
    let rest = match text.strip_prefix("https://") {
        Some(r) => r,
        None => return fail(2, "only https:// URLs are allowed"),
    };
    let (authority, path) = match rest.find(|c| c == '/' || c == '?') {
        Some(i) => (&rest[..i], rest[i..].to_string()),
        None => (rest, "/".to_string()),
    };
    let path = if path.starts_with('?') { format!("/{path}") } else { path };
    let path = path.split('#').next().unwrap_or("/").to_string();
    if authority.contains('@') || authority.is_empty() {
        return fail(2, "the URL must not carry credentials");
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) => match p.parse::<u16>() {
            Ok(p) => (h, p),
            Err(_) => return fail(2, "bad port in URL"),
        },
        None => (authority, 443),
    };
    if !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return fail(2, "bad host in URL");
    }
    if path.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return fail(2, "bad path in URL");
    }
    Ok(Url { host: host.to_ascii_lowercase(), port, path })
}

fn roots() -> Result<Arc<RootCertStore>, Fail> {
    let mut store = RootCertStore::empty();
    let found = rustls_native_certs::load_native_certs();
    for cert in found.certs {
        let _ = store.add(cert);
    }
    if store.is_empty() {
        return fail(60, "no trusted root certificates could be read from the system store");
    }
    Ok(Arc::new(store))
}

fn tls_config(roots: &Arc<RootCertStore>, ech: Option<&[u8]>) -> Result<Arc<ClientConfig>, Fail> {
    let provider = Arc::new(aws_lc_rs::default_provider());
    let builder = ClientConfig::builder_with_provider(provider);
    let builder = match ech {
        Some(list) => {
            let config = EchConfig::new(EchConfigListBytes::from(list.to_vec()), aws_lc_rs::hpke::ALL_SUPPORTED_SUITES)
                .map_err(|e| Fail { code: 35, msg: format!("the site's ECH config is not usable: {e}") })?;
            builder
                .with_ech(EchMode::from(config))
                .map_err(|e| Fail { code: 35, msg: format!("ECH setup failed: {e}") })?
        }
        None => builder
            .with_safe_default_protocol_versions()
            .map_err(|e| Fail { code: 35, msg: format!("TLS setup failed: {e}") })?,
    };
    let mut config = builder.with_root_certificates(roots.clone()).with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(config))
}

fn remaining(deadline: Instant) -> Result<Duration, Fail> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left < Duration::from_millis(50) {
        return fail(28, "ran out of time");
    }
    Ok(left)
}

type Tls = StreamOwned<ClientConnection, TcpStream>;

// The socket timeout is armed before every read and write: a value fixed at connect time would let a slow
// trickle outlive --max-time, and the host would then kill the process without removing its part file.
fn refresh_timeouts(tls: &Tls, deadline: Instant) -> Result<(), Fail> {
    let left = remaining(deadline)?;
    let _ = tls.sock.set_read_timeout(Some(left));
    let _ = tls.sock.set_write_timeout(Some(left));
    Ok(())
}

fn io_fail(e: &io::Error, code: u8, what: &str) -> Fail {
    if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) {
        return Fail { code: 28, msg: format!("{what}: ran out of time") };
    }
    if let Some(inner) = e.get_ref().and_then(|i| i.downcast_ref::<rustls::Error>()) {
        if let rustls::Error::InvalidCertificate(c) = inner {
            return Fail { code: 60, msg: format!("{what}: certificate not trusted ({c:?})") };
        }
        return Fail { code: 35, msg: format!("{what}: TLS error: {inner}") };
    }
    Fail { code, msg: format!("{what}: {e}") }
}

fn connect(url: &Url, config: Arc<ClientConfig>, deadline: Instant) -> Result<Tls, Fail> {
    let addrs: Vec<_> = (url.host.as_str(), url.port)
        .to_socket_addrs()
        .map_err(|e| Fail { code: 6, msg: format!("could not resolve {}: {e}", url.host) })?
        .collect();
    if addrs.is_empty() {
        return fail(6, format!("could not resolve {}", url.host));
    }
    // Each address gets a full try (TCP and TLS handshake): a cut on one address does not end the download.
    let mut last: Option<Fail> = None;
    for addr in addrs {
        match connect_addr(url, &addr, config.clone(), deadline) {
            Ok(tls) => return Ok(tls),
            Err(f) => {
                if f.code == 28 || f.code == 60 {
                    return Err(f);
                }
                last = Some(Fail { code: f.code, msg: format!("{} [{}]", f.msg, addr.ip()) });
            }
        }
    }
    Err(last.unwrap_or(Fail { code: 7, msg: format!("could not connect to {}", url.host) }))
}

fn connect_addr(url: &Url, addr: &std::net::SocketAddr, config: Arc<ClientConfig>, deadline: Instant) -> Result<Tls, Fail> {
    let tcp = TcpStream::connect_timeout(addr, remaining(deadline)?.min(Duration::from_secs(10)))
        .map_err(|e| Fail { code: 7, msg: format!("could not connect to {}: {e}", url.host) })?;
    let name = ServerName::try_from(url.host.clone())
        .map_err(|_| Fail { code: 2, msg: format!("bad server name {}", url.host) })?;
    let conn = ClientConnection::new(config, name).map_err(|e| Fail { code: 35, msg: format!("TLS setup failed: {e}") })?;
    let mut tls = StreamOwned::new(conn, tcp);
    while tls.conn.is_handshaking() {
        refresh_timeouts(&tls, deadline)?;
        tls.conn
            .complete_io(&mut tls.sock)
            .map_err(|e| {
                let f = io_fail(&e, 35, &format!("TLS handshake with {}", url.host));
                if f.code == 28 { f } else { Fail { code: if f.code == 60 { 60 } else { 35 }, msg: f.msg } }
            })?;
    }
    Ok(tls)
}

struct Head {
    status: u16,
    headers: Vec<(String, String)>,
}

impl Head {
    fn get(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

fn send_get(tls: &mut Tls, url: &Url, accept: &str, deadline: Instant) -> Result<(), Fail> {
    let host = if url.port == 443 { url.host.clone() } else { format!("{}:{}", url.host, url.port) };
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: {USER_AGENT}\r\nAccept: {accept}\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n",
        url.path
    );
    refresh_timeouts(tls, deadline)?;
    tls.write_all(request.as_bytes()).map_err(|e| io_fail(&e, 56, "sending the request"))?;
    refresh_timeouts(tls, deadline)?;
    tls.flush().map_err(|e| io_fail(&e, 56, "sending the request"))
}

fn read_head(reader: &mut BufReader<Tls>, deadline: Instant) -> Result<Head, Fail> {
    let mut total = 0usize;
    let mut line = String::new();
    refresh_timeouts(reader.get_ref(), deadline)?;
    reader.read_line(&mut line).map_err(|e| io_fail(&e, 56, "reading the response"))?;
    total += line.len();
    let mut parts = line.split_whitespace();
    let version = parts.next().unwrap_or("");
    let status = parts.next().and_then(|s| s.parse::<u16>().ok());
    let status = match (version.starts_with("HTTP/1."), status) {
        (true, Some(s)) => s,
        _ => return fail(56, "the server did not answer with HTTP/1.x"),
    };
    let mut headers = Vec::new();
    loop {
        line.clear();
        refresh_timeouts(reader.get_ref(), deadline)?;
        let n = reader.read_line(&mut line).map_err(|e| io_fail(&e, 56, "reading the response headers"))?;
        total += n;
        if n == 0 || total > MAX_HEADER_BYTES {
            return fail(56, "the response headers were cut or too large");
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }
    Ok(Head { status, headers })
}

// Copies the body to `out`, honouring chunked encoding and Content-Length. Returns the byte count.
fn copy_body(reader: &mut BufReader<Tls>, head: &Head, out: &mut dyn Write, deadline: Instant) -> Result<u64, Fail> {
    let chunked = head.get("transfer-encoding").map(|v| v.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    if chunked {
        loop {
            refresh_timeouts(reader.get_ref(), deadline)?;
            let mut size_line = String::new();
            reader.by_ref().take(MAX_CHUNK_LINE).read_line(&mut size_line).map_err(|e| io_fail(&e, 56, "reading the body"))?;
            let size_text = size_line.trim().split(';').next().unwrap_or("");
            let mut size = u64::from_str_radix(size_text, 16).map_err(|_| Fail { code: 56, msg: "bad chunk in the body".into() })?;
            if size == 0 {
                return Ok(total);
            }
            while size > 0 {
                refresh_timeouts(reader.get_ref(), deadline)?;
                let want = size.min(buf.len() as u64) as usize;
                let n = reader.read(&mut buf[..want]).map_err(|e| io_fail(&e, 56, "reading the body"))?;
                if n == 0 {
                    return fail(56, "the body was cut short");
                }
                if total + n as u64 > MAX_BODY_BYTES {
                    return fail(63, format!("the file is larger than {MAX_BODY_BYTES} bytes"));
                }
                out.write_all(&buf[..n]).map_err(|e| Fail { code: 23, msg: format!("writing the file: {e}") })?;
                total += n as u64;
                size -= n as u64;
            }
            refresh_timeouts(reader.get_ref(), deadline)?;
            let mut crlf = String::new();
            reader.by_ref().take(MAX_CHUNK_LINE).read_line(&mut crlf).map_err(|e| io_fail(&e, 56, "reading the body"))?;
        }
    }
    let expected = head.get("content-length").and_then(|v| v.parse::<u64>().ok());
    if let Some(len) = expected {
        if len > MAX_BODY_BYTES {
            return fail(63, format!("the file is {len} bytes, larger than {MAX_BODY_BYTES}"));
        }
    }
    loop {
        refresh_timeouts(reader.get_ref(), deadline)?;
        if let Some(len) = expected {
            if total >= len {
                return Ok(total);
            }
        }
        let n = match reader.read(&mut buf) {
            Ok(n) => n,
            // Without Content-Length the body ends when the connection does; a missing close_notify is then fine.
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof && expected.is_none() => 0,
            Err(e) => return Err(io_fail(&e, 56, "reading the body")),
        };
        if n == 0 {
            if let Some(len) = expected {
                if total < len {
                    return fail(56, format!("the body was cut short ({total} of {len} bytes)"));
                }
            }
            return Ok(total);
        }
        if total + n as u64 > MAX_BODY_BYTES {
            return fail(63, format!("the file is larger than {MAX_BODY_BYTES} bytes"));
        }
        out.write_all(&buf[..n]).map_err(|e| Fail { code: 23, msg: format!("writing the file: {e}") })?;
        total += n as u64;
    }
}

// The DoH work gets at most DOH_BUDGET and never more than the download has left.
fn doh_deadline(deadline: Instant) -> Result<Instant, Fail> {
    Ok(Instant::now() + remaining(deadline)?.min(DOH_BUDGET))
}

// Reads the host's ECH config from its HTTPS record, over DNS-over-HTTPS. None when the site publishes none.
fn lookup_ech(host: &str, roots: &Arc<RootCertStore>, deadline: Instant) -> Result<Option<Vec<u8>>, Fail> {
    let doh_deadline = doh_deadline(deadline)?;
    let mut last = None;
    for round in 0..2 {
        for (doh, path) in DOH_RESOLVERS {
            match lookup_ech_at(host, doh, path, roots, doh_deadline) {
                Ok(v) => return Ok(v),
                Err(f) => {
                    if f.code == 28 {
                        return Err(f);
                    }
                    last = Some(f);
                }
            }
        }
        if round == 0 {
            let pause = Instant::now() + Duration::from_millis(300);
            if pause >= doh_deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    Err(last.unwrap_or(Fail { code: 28, msg: "the DNS-over-HTTPS lookup ran out of its 5 s budget".into() }))
}

fn lookup_ech_at(host: &str, doh: &str, path: &str, roots: &Arc<RootCertStore>, deadline: Instant) -> Result<Option<Vec<u8>>, Fail> {
    let url = Url { host: doh.to_string(), port: 443, path: format!("{path}?name={host}&type=HTTPS") };
    let tls = connect(&url, tls_config(roots, None)?, deadline)
        .map_err(|f| Fail { code: f.code, msg: format!("DNS-over-HTTPS lookup failed: {}", f.msg) })?;
    let mut reader = BufReader::new(tls);
    send_get(reader.get_mut(), &url, "application/dns-json", deadline)?;
    let head = read_head(&mut reader, deadline)?;
    if head.status != 200 {
        return fail(6, format!("DNS-over-HTTPS lookup answered HTTP {}", head.status));
    }
    let mut body = Vec::new();
    copy_body(&mut reader, &head, &mut body, deadline)?;
    let json: serde_json::Value =
        serde_json::from_slice(&body).map_err(|_| Fail { code: 6, msg: "DNS-over-HTTPS answer is not JSON".into() })?;
    let answers = json.get("Answer").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    for answer in answers {
        if answer.get("type").and_then(|t| t.as_u64()) != Some(65) {
            continue;
        }
        if let Some(data) = answer.get("data").and_then(|d| d.as_str()) {
            if let Some(ech) = ech_from_record(data) {
                return Ok(Some(ech));
            }
        }
    }
    Ok(None)
}

// An HTTPS record in presentation form (`1 . alpn=h2 ech=BASE64 ...`) or RFC 3597 generic form (`\# N hex...`).
fn ech_from_record(data: &str) -> Option<Vec<u8>> {
    let data = data.trim();
    if let Some(rest) = data.strip_prefix("\\#") {
        let mut words = rest.split_whitespace();
        words.next()?; // length
        let hex: String = words.collect();
        let wire = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
            .collect::<Option<Vec<u8>>>()?;
        return ech_from_wire(&wire);
    }
    let start = data.find("ech=")? + 4;
    let value: String = data[start..].trim_start_matches('"').chars().take_while(|c| !c.is_whitespace() && *c != '"').collect();
    base64::engine::general_purpose::STANDARD.decode(value).ok()
}

fn ech_from_wire(wire: &[u8]) -> Option<Vec<u8>> {
    let mut i = 2; // SvcPriority
    loop {
        let len = *wire.get(i)? as usize;
        i += 1;
        if len == 0 {
            break;
        }
        i += len;
    }
    while i + 4 <= wire.len() {
        let key = u16::from_be_bytes([wire[i], wire[i + 1]]);
        let len = u16::from_be_bytes([wire[i + 2], wire[i + 3]]) as usize;
        let value = wire.get(i + 4..i + 4 + len)?;
        if key == 5 {
            return Some(value.to_vec());
        }
        i += 4 + len;
    }
    None
}

fn redirect_target(base: &Url, location: &str) -> Result<Url, Fail> {
    if location.starts_with("https://") {
        return parse_url(location);
    }
    if location.starts_with("http://") {
        return fail(47, "refusing a redirect to plain http");
    }
    if location.starts_with("//") {
        return parse_url(&format!("https:{location}"));
    }
    let path = if location.starts_with('/') {
        location.to_string()
    } else {
        let dir = base.path.split('?').next().unwrap_or("/");
        let dir = &dir[..dir.rfind('/').map(|i| i + 1).unwrap_or(1)];
        format!("{dir}{location}")
    };
    Ok(Url { host: base.host.clone(), port: base.port, path })
}

struct Done {
    status: u16,
    bytes: u64,
    content_type: String,
    ech: bool,
}

fn download(first: Url, target: &Path, use_ech: bool, deadline: Instant) -> Result<Done, Fail> {
    let roots = roots()?;
    let mut url = first;
    for _ in 0..=MAX_REDIRECTS {
        let mut ech_note = String::new();
        let ech = if use_ech {
            match lookup_ech(&url.host, &roots, deadline) {
                Ok(v) => v,
                Err(f) => {
                    ech_note = format!(" (the ECH config could not be read: {})", f.msg);
                    None
                }
            }
        } else {
            None
        };
        let mut attempt = 0;
        let tls = loop {
            match connect(&url, tls_config(&roots, ech.as_deref())?, deadline) {
                Ok(t) => break t,
                Err(mut f) => {
                    attempt += 1;
                    if f.code == 35 && attempt < 3 && remaining(deadline).is_ok() {
                        std::thread::sleep(Duration::from_millis(800));
                        continue;
                    }
                    f.msg.push_str(&ech_note);
                    return Err(f);
                }
            }
        };
        let ech_used = matches!(tls.conn.ech_status(), EchStatus::Accepted);
        let mut reader = BufReader::new(tls);
        send_get(reader.get_mut(), &url, "*/*", deadline)?;
        let head = read_head(&mut reader, deadline)?;
        if matches!(head.status, 301 | 302 | 303 | 307 | 308) {
            let location = match head.get("location") {
                Some(l) => l.to_string(),
                None => return fail(22, format!("HTTP {} without a Location", head.status)),
            };
            url = redirect_target(&url, &location)?;
            continue;
        }
        if !(200..300).contains(&head.status) {
            return fail(22, format!("the server answered HTTP {}", head.status));
        }
        let content_type = head.get("content-type").unwrap_or("-").split(';').next().unwrap_or("-").trim().to_string();
        let part = part_path(target);
        if let Some(dir) = target.parent() {
            if !dir.as_os_str().is_empty() {
                fs::create_dir_all(dir).map_err(|e| Fail { code: 23, msg: format!("creating the folder: {e}") })?;
            }
        }
        cleanup_stale_parts(target);
        let mut file = File::create(&part).map_err(|e| Fail { code: 23, msg: format!("creating the file: {e}") })?;
        let result = copy_body(&mut reader, &head, &mut file, deadline).and_then(|n| {
            file.sync_all().map_err(|e| Fail { code: 23, msg: format!("writing the file: {e}") })?;
            Ok(n)
        });
        drop(file);
        let bytes = match result {
            Ok(n) => n,
            Err(f) => {
                let _ = fs::remove_file(&part);
                return Err(f);
            }
        };
        if bytes == 0 {
            let _ = fs::remove_file(&part);
            return fail(22, "the server answered with an empty file");
        }
        // rename replaces an existing file in one step (MoveFileEx with REPLACE_EXISTING on Windows). The target is
        // never deleted first: a second download of the same file must not remove one that already landed.
        if let Err(e) = fs::rename(&part, target) {
            let _ = fs::remove_file(&part);
            return fail(23, format!("moving the file into place: {e}"));
        }
        return Ok(Done { status: head.status, bytes, content_type, ech: ech_used });
    }
    fail(47, "too many redirects")
}

fn part_path(target: &Path) -> PathBuf {
    // The process id keeps two downloads of the same file (the watcher and a tool call) from sharing a part file.
    let mut name = target.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".{}.part", std::process::id()));
    target.with_file_name(name)
}

// A host kill does not let the process remove its part file. Older leftovers for the same target (well past any
// --max-time the plugin passes) are removed here; a recent part of another live download is left alone.
fn cleanup_stale_parts(target: &Path) {
    let (Some(dir), Some(file_name)) = (target.parent(), target.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    let prefix = format!("{file_name}.");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with(&prefix) || !name.ends_with(".part") {
            continue;
        }
        let stale = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| now.duration_since(t).ok())
            .map(|age| age > PART_STALE_AFTER)
            .unwrap_or(false);
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn run() -> Result<Done, Fail> {
    let mut args = std::env::args().skip(1);
    let mut out: Option<PathBuf> = None;
    let mut url: Option<String> = None;
    let mut max_time: u64 = 60;
    let mut use_ech = true;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-o" => out = args.next().map(PathBuf::from),
            "--max-time" => {
                max_time = match args.next().and_then(|v| v.parse::<u64>().ok()) {
                    Some(v) if v > 0 => v,
                    _ => return fail(2, "--max-time needs a positive number of seconds"),
                }
            }
            "--no-ech" => use_ech = false,
            _ if url.is_none() && !arg.starts_with('-') => url = Some(arg),
            _ => return fail(2, format!("unknown argument {arg:?}")),
        }
    }
    let (out, url) = match (out, url) {
        (Some(o), Some(u)) => (o, u),
        _ => return fail(2, "usage: nyx-fetch [--max-time SECONDS] [--no-ech] -o FILE URL"),
    };
    if !out.is_absolute() {
        return fail(2, "the output file must be an absolute path");
    }
    let deadline = Instant::now() + Duration::from_secs(max_time);
    download(parse_url(&url)?, &out, use_ech, deadline)
}

fn main() -> ExitCode {
    match run() {
        Ok(done) => {
            println!("{} {} {} {}", done.status, done.bytes, done.content_type, if done.ech { "accepted" } else { "off" });
            ExitCode::SUCCESS
        }
        Err(f) => {
            eprintln!("nyx-fetch: {}", f.msg);
            ExitCode::from(f.code)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_urls() {
        let u = parse_url("https://file.deepytb.com/a/b.png?x=1#frag").ok().unwrap();
        assert_eq!(u.host, "file.deepytb.com");
        assert_eq!(u.port, 443);
        assert_eq!(u.path, "/a/b.png?x=1");
        assert!(parse_url("http://x.com/").is_err());
        assert!(parse_url("https://user:pw@x.com/").is_err());
        assert_eq!(parse_url("https://x.com").ok().unwrap().path, "/");
    }

    #[test]
    fn reads_ech_presentation_form() {
        let ech = ech_from_record("1 . alpn=\"h3,h2\" ipv4hint=1.2.3.4 ech=AEX+DQ== ipv6hint=::1").unwrap();
        assert_eq!(ech, vec![0x00, 0x45, 0xfe, 0x0d]);
        assert!(ech_from_record("1 . alpn=h2").is_none());
    }

    #[test]
    fn reads_ech_generic_form() {
        // priority 1, target ".", alpn (key 1) "h2", ech (key 5) 3 bytes.
        let record = "\\# 18 00 01 00 00 01 00 03 02 68 32 00 05 00 03 aa bb cc";
        assert_eq!(ech_from_record(record).unwrap(), vec![0xaa, 0xbb, 0xcc]);
    }

    #[test]
    fn redirects_stay_on_https() {
        let base = parse_url("https://a.com/x/y.png").ok().unwrap();
        assert!(redirect_target(&base, "http://b.com/").is_err());
        assert_eq!(redirect_target(&base, "z.png").ok().unwrap().path, "/x/z.png");
        assert_eq!(redirect_target(&base, "/q").ok().unwrap().path, "/q");
        assert_eq!(redirect_target(&base, "https://b.com/w").ok().unwrap().host, "b.com");
    }

    #[test]
    fn doh_gets_its_own_short_budget() {
        let far = Instant::now() + Duration::from_secs(600);
        let left = doh_deadline(far).ok().unwrap().saturating_duration_since(Instant::now());
        assert!(left <= DOH_BUDGET && left > Duration::from_secs(4), "capped at 5 s: {left:?}");
        let near = Instant::now() + Duration::from_millis(400);
        let left = doh_deadline(near).ok().unwrap().saturating_duration_since(Instant::now());
        assert!(left <= Duration::from_millis(400), "never beyond the download deadline: {left:?}");
        assert!(doh_deadline(Instant::now() - Duration::from_secs(1)).is_err());
    }

    #[test]
    fn stale_parts_are_removed_and_fresh_ones_kept() {
        let dir = std::env::temp_dir().join(format!("nyx-fetch-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("video.mp4");
        let old = dir.join("video.mp4.111.part");
        let fresh = dir.join("video.mp4.222.part");
        let other = dir.join("other.mp4.333.part");
        std::fs::write(&old, b"old").unwrap();
        std::fs::write(&fresh, b"fresh").unwrap();
        std::fs::write(&other, b"other").unwrap();
        let three_hours_ago = SystemTime::now() - Duration::from_secs(3 * 60 * 60);
        std::fs::File::options().write(true).open(&old).unwrap().set_modified(three_hours_ago).unwrap();
        std::fs::File::options().write(true).open(&other).unwrap().set_modified(three_hours_ago).unwrap();
        cleanup_stale_parts(&target);
        assert!(!old.exists(), "an old part of this target is removed");
        assert!(fresh.exists(), "a recent part is left for a live download");
        assert!(other.exists(), "another target's part is left alone");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
