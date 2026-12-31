"use strict";

// Data table and pure builders for the reAPI image models added after the gpt-image family.
// Plain CommonJS with no dependencies, no globalThis and no Node APIs: a restricted host VM runs it.
// Every value below comes from the live model page in _docs/m-*.txt; nothing is guessed.
// Option names are normalised across models: references are always image_urls and the shape is
// usually aspect_ratio. Each control names the wire field it translates to.

const MODELS = {
  "muse-image-2": {
    id: "muse-image-2",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "aspect_ratio",
        values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "auto"],
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["1K", "2K", "4MP", "auto"],
        default: "1K",
      },
      content_filter: { type: "boolean", field: "content_filter", default: true },
      image_urls: { type: "url-list", field: "image_urls", max: 10 },
    },
    notes: [
      "size is an aspect-ratio preset in the doc and is not exposed; the shape option aspect_ratio is sent as aspect_ratio",
      "pricing lists r1k (5) and r2k (8) only; 4MP and auto have no documented price",
    ],
  },

  "doubao-seedream-5-5": {
    id: "doubao-seedream-5-5",
    n: false,
    controls: {
      resolution: {
        type: "enum-or-custom",
        field: "size",
        values: ["2K", "1.5K", "1K", "2880x2880", "3840x2160", "2160x3840", "auto"],
        default: "2K",
      },
      background: {
        type: "enum",
        field: "background",
        values: ["auto", "opaque", "transparent"],
        default: "auto",
      },
      output_format: {
        type: "enum",
        field: "output_format",
        values: ["png", "jpeg"],
        default: "png",
      },
      content_filter: { type: "boolean", field: "content_filter", default: true },
      image_urls: { type: "url-list", field: "image", max: 10 },
    },
    notes: [
      "the doc's size field is a resolution tier / size preset, exposed as resolution and sent as size",
      "the doc has no ratio field, so aspect_ratio is not offered",
      "layer_decomposition, layer_decomposition_options, optimize_prompt_options and watermark are left out",
      "no n is documented, so none is sent",
    ],
  },

  "doubao-seedream-5-0-pro": {
    id: "doubao-seedream-5-0-pro",
    n: false,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "aspect_ratio",
        values: ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"],
        default: "1:1",
      },
      resolution: {
        type: "enum-or-custom",
        field: "size",
        values: ["1K", "1.5K", "2K"],
        default: "1K",
      },
      background: {
        type: "enum",
        field: "background",
        values: ["opaque", "transparent"],
        default: "opaque",
      },
      output_format: {
        type: "enum",
        field: "output_format",
        values: ["jpeg", "png"],
        default: "jpeg",
      },
      content_filter: { type: "boolean", field: "content_filter", default: true },
      image_urls: { type: "url-list", field: "image_urls", max: 10 },
    },
    notes: [
      "the doc's size field is a resolution tier / custom size, exposed as resolution and sent as size",
      "the example request shows quality:high but the Input schema lists no quality field",
      "layer_decomposition and optimize_prompt_options are left out",
      "no n is documented, so none is sent",
    ],
  },

  "flux-3.1-image": {
    id: "flux-3.1-image",
    n: true,
    controls: {
      mode: {
        type: "enum",
        field: "mode",
        values: ["quality", "fast"],
        default: "quality",
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["1MP", "2MP", "4MP", "8MP", "12MP", "16MP"],
        default: "1MP",
      },
      aspect_ratio: {
        type: "enum",
        field: "aspect_ratio",
        values: [
          "auto", "match_first_image", "21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4",
          "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2", "9:21",
        ],
        default: "auto",
      },
      image_urls: { type: "url-list", field: "image_urls", max: 10 },
      mask_url: { type: "url", field: "mask_url", max: 1 },
      output_format: {
        type: "enum",
        field: "output_format",
        values: ["jpeg", "png"],
        default: "jpeg",
      },
      safety_tolerance: { type: "integer", field: "safety_tolerance", min: 0, max: 2, default: 2 },
      content_filter: { type: "boolean", field: "content_filter", default: true },
      width: { type: "integer", field: "width", min: 177, max: 16384 },
      height: { type: "integer", field: "height", min: 177, max: 16384 },
    },
    notes: [
      "the doc's size string is an aspect-ratio preset and is not exposed; shape uses aspect_ratio",
      "grounding and bounding_boxes are left out",
      "n is documented only as 1-1 and is always sent as n:1; n is not an option",
    ],
  },

  "qwen-image-3.0": {
    id: "qwen-image-3.0",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "size",
        values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
        default: "1:1",
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["1K", "2K"],
        default: "1K",
      },
      negative_prompt: { type: "string", field: "negative_prompt" },
      prompt_extend: { type: "boolean", field: "prompt_extend", default: false },
      prompt_extend_mode: {
        type: "enum",
        field: "prompt_extend_mode",
        values: ["direct", "agent"],
      },
      content_filter: { type: "boolean", field: "content_filter", default: true },
      image_urls: { type: "url-list", field: "image_urls", max: 3 },
    },
    notes: [
      "the doc's size field is an aspect-ratio preset, so the shape option aspect_ratio is sent as size",
      "n is documented as 1-6 and is always sent as n:1; n is not an option",
      "standard pricing is one price; pro pricing is 1K/2K, plus 3 credits per reference image",
    ],
  },

  "qwen-image-3.0-pro": {
    id: "qwen-image-3.0-pro",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "size",
        values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"],
        default: "1:1",
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["1K", "2K"],
        default: "1K",
      },
      negative_prompt: { type: "string", field: "negative_prompt" },
      prompt_extend: { type: "boolean", field: "prompt_extend", default: false },
      prompt_extend_mode: {
        type: "enum",
        field: "prompt_extend_mode",
        values: ["direct", "agent"],
      },
      content_filter: { type: "boolean", field: "content_filter", default: true },
      image_urls: { type: "url-list", field: "image_urls", max: 3 },
    },
    notes: [
      "same schema as qwen-image-3.0; the shape option aspect_ratio is sent as size",
      "n is documented as 1-6 and is always sent as n:1; n is not an option",
      "pro pricing is 1K (35) or 2K (69), plus 3 credits per reference image",
    ],
  },

  "grok-imagine-image-2-0": {
    id: "grok-imagine-image-2-0",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "aspect_ratio",
        values: [
          "1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5", "19.5:9", "9:20",
          "20:9", "1:2", "2:1", "auto",
        ],
        default: "1:1",
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["quality", "1k", "2k"],
        default: "quality",
      },
      quality: {
        type: "enum",
        field: "quality",
        values: ["low", "medium"],
        default: "medium",
      },
      image_urls: { type: "url-list", field: "image_urls", max: 10 },
    },
    notes: [
      "the doc also lists a 7-value size preset; the shape option aspect_ratio is sent as aspect_ratio and size is not exposed",
      "standard channel price is flat 18 credits per image",
      "n is documented as 1-12 and is always sent as n:1; n is not an option",
    ],
  },

  "grok-imagine-image-2.0-official": {
    id: "grok-imagine-image-2.0-official",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "aspect_ratio",
        values: [
          "1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "9:19.5", "19.5:9", "9:20",
          "20:9", "1:2", "2:1", "auto",
        ],
        default: "1:1",
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["quality", "1k", "2k"],
        default: "quality",
      },
      quality: {
        type: "enum",
        field: "quality",
        values: ["low", "medium"],
        default: "medium",
      },
      image_urls: { type: "url-list", field: "image_urls", max: 10 },
    },
    notes: [
      "the doc also lists a 7-value size preset; the shape option aspect_ratio is sent as aspect_ratio and size is not exposed",
      "official pricing needs resolution 1k or 2k and quality low or medium; the default resolution quality has no listed price",
      "n is documented as 1-12 and is always sent as n:1; n is not an option",
    ],
  },

  "mai-image-2.7": {
    id: "mai-image-2.7",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum-or-custom",
        field: "size",
        values: [
          "1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21",
          "4:1", "1:4",
        ],
        default: "1:1",
      },
      resolution: {
        type: "enum",
        field: "resolution",
        values: ["1K", "2K"],
        default: "1K",
      },
      width: { type: "integer", field: "width", min: 768, max: 4096 },
      height: { type: "integer", field: "height", min: 768, max: 4096 },
      background: {
        type: "enum",
        field: "background",
        values: ["auto", "opaque"],
        default: "auto",
      },
      image_urls: { type: "url-list", field: "image_urls", max: 5 },
    },
    notes: [
      "the doc's size field is an aspect-ratio preset or custom value, so the shape option aspect_ratio is sent as size",
      "token billed (textInput, imageInput, imageOutput); credits() returns null",
      "n is documented as 1-1 and is always sent as n:1; n is not an option",
    ],
  },

  "z-image-pro": {
    id: "z-image-pro",
    n: false,
    controls: {
      width: { type: "integer", field: "width", min: 256, max: 2560, default: 1024 },
      height: { type: "integer", field: "height", min: 256, max: 2560, default: 1024 },
      seed: { type: "integer", field: "seed", min: 0, max: 2147483647 },
      prompt_extend: { type: "boolean", field: "prompt_extend", default: false },
    },
    notes: [
      "the doc only documents width and height for shape, so width and height are accepted and aspect_ratio is not offered",
      "no reference image field and no n are documented",
      "flat price: 20 credits per image",
    ],
  },

  "flux-kontext-pro": {
    id: "flux-kontext-pro",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "size",
        values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21"],
        default: "1:1",
      },
      output_format: {
        type: "enum",
        field: "output_format",
        values: ["png", "jpeg", "webp"],
        default: "png",
      },
      safety_tolerance: { type: "integer", field: "safety_tolerance", min: 0, max: 6, default: 0 },
      prompt_upsampling: { type: "boolean", field: "prompt_upsampling", default: false },
      seed: { type: "integer", field: "seed" },
      image_urls: { type: "url-list", field: "image_urls", max: 4 },
    },
    notes: [
      "the doc's size field is an aspect-ratio preset, so the shape option aspect_ratio is sent as size",
      "seed is documented as an integer with no range, so any integer passes",
      "n is documented as 1-1 and is always sent as n:1; n is not an option",
    ],
  },

  "flux-kontext-max": {
    id: "flux-kontext-max",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum",
        field: "size",
        values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9", "9:21"],
        default: "1:1",
      },
      output_format: {
        type: "enum",
        field: "output_format",
        values: ["png", "jpeg", "webp"],
        default: "png",
      },
      safety_tolerance: { type: "integer", field: "safety_tolerance", min: 0, max: 6, default: 0 },
      prompt_upsampling: { type: "boolean", field: "prompt_upsampling", default: false },
      seed: { type: "integer", field: "seed" },
      image_urls: { type: "url-list", field: "image_urls", max: 4 },
    },
    notes: [
      "same schema as flux-kontext-pro; the shape option aspect_ratio is sent as size",
      "seed is documented as an integer with no range, so any integer passes",
      "n is documented as 1-1 and is always sent as n:1; n is not an option",
    ],
  },

  "minimax-h3-image": {
    id: "minimax-h3-image",
    n: true,
    controls: {
      aspect_ratio: {
        type: "enum-or-custom",
        field: "aspect_ratio",
        values: ["auto", "1:1", "3:2", "2:3", "16:9", "9:16"],
        default: "1:1",
      },
      resolution: {
        type: "enum",
        field: "area",
        values: ["1K", "2K", "4K"],
        default: "1K",
      },
      disable_prompt_enhanced: { type: "boolean", field: "disable_prompt_enhanced", default: false },
      output_format: {
        type: "enum",
        field: "output_format",
        values: ["jpeg", "jpg", "png"],
        default: "jpeg",
      },
      output_compression: { type: "integer", field: "output_compression", min: 0, max: 100, default: 95 },
      image_urls: { type: "url-list", field: "images", max: 16 },
    },
    notes: [
      "the doc's images field is sent as images; the doc's area field is the resolution tier, exposed as resolution and sent as area",
      "the doc's size string is an aspect-ratio preset and is not exposed; shape uses aspect_ratio",
      "aigc_watermark, response_format and stream are left out",
      "token billed (textInput, imageInput, imageOutput); credits() returns null",
      "n is documented as 1-10 and is always sent as n:1; n is not an option",
    ],
  },
};

function has(model) {
  return typeof model === "string" && Object.prototype.hasOwnProperty.call(MODELS, model);
}

function defOf(model) {
  return has(model) ? MODELS[model] : null;
}

function fail(message) {
  throw new Error(message);
}

function promptOf(model, prompt) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    fail(`prompt must be a non-empty string for model ${model}`);
  }
  return prompt.trim();
}

function optionsOf(model, options) {
  if (options === undefined || options === null) {
    return {};
  }
  if (typeof options !== "object" || Array.isArray(options)) {
    fail(`options must be an object for model ${model}`);
  }
  return options;
}

// Public HTTPS URL check, same rules as providers.js: FQDN or public IP literal, no userinfo, no
// loopback/private/link-local/reserved address and no intranet name. Parsed by hand.
function isPublicHttpsUrl(value) {
  if (typeof value !== "string" || value === "" || /\s/.test(value)) {
    return false;
  }
  const match = /^https:\/\/([^/?#]+)/i.exec(value);
  if (!match) {
    return false;
  }
  const authority = match[1];
  if (authority === "" || authority.indexOf("@") >= 0) {
    return false;
  }
  let host = "";
  let port = "";
  if (authority.charAt(0) === "[") {
    const close = authority.indexOf("]");
    if (close < 0) {
      return false;
    }
    host = authority.slice(1, close).toLowerCase();
    const rest = authority.slice(close + 1);
    if (rest !== "") {
      if (!/^:\d{1,5}$/.test(rest)) {
        return false;
      }
      port = rest.slice(1);
    }
    if (host === "" || !/^[0-9a-f:]+$/.test(host)) {
      return false;
    }
    const first = host.split(":")[0];
    const firstValue = first === "" ? 0 : parseInt(first, 16);
    if (!(firstValue >= 0x2000 && firstValue <= 0x3fff)) {
      return false;
    }
    if (host.indexOf("2001:db8:") === 0 || host.indexOf("2001:0db8:") === 0) {
      return false;
    }
  } else {
    if (authority.indexOf("[") >= 0 || authority.indexOf("]") >= 0) {
      return false;
    }
    const parts = authority.split(":");
    if (parts.length > 2) {
      return false;
    }
    host = parts[0].toLowerCase().replace(/\.$/, "");
    port = parts.length === 2 ? parts[1] : "";
    if (port !== "" && !/^\d{1,5}$/.test(port)) {
      return false;
    }
    if (
      host === "" ||
      host === "localhost" ||
      /\.(localhost|local|internal|lan|home|corp|intranet|localdomain)$/.test(host)
    ) {
      return false;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      if (ipv4.slice(1).some((part) => Number(part) > 255 || (part.length > 1 && part.charAt(0) === "0"))) {
        return false;
      }
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      const c = Number(ipv4[3]);
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        a >= 224 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254) ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 192 && b === 0 && c === 2) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113)
      ) {
        return false;
      }
    } else {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        return false;
      }
      const labels = host.split(".");
      if (labels.length < 2) {
        return false;
      }
      if (!labels.every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label))) {
        return false;
      }
      if (!/[a-z]/.test(labels[labels.length - 1])) {
        return false;
      }
    }
  }
  if (port !== "") {
    const portNumber = Number(port);
    if (!(portNumber >= 1 && portNumber <= 65535)) {
      return false;
    }
  }
  return true;
}

function customShape(value) {
  return /^[1-9]\d*:[1-9]\d*$/.test(value) || /^[1-9]\d*[xX][1-9]\d*$/.test(value);
}

function rangeText(c) {
  if (typeof c.min === "number" && typeof c.max === "number") {
    return ` from ${c.min} to ${c.max}`;
  }
  if (typeof c.min === "number") {
    return ` of at least ${c.min}`;
  }
  if (typeof c.max === "number") {
    return ` of at most ${c.max}`;
  }
  return "";
}

function validateControl(model, name, c, value) {
  if (c.type === "enum") {
    if (!c.values.includes(value)) {
      fail(
        `option ${name} for model ${model} must be one of ${c.values.join(", ")} (got ${JSON.stringify(value)})`,
      );
    }
    return value;
  }
  if (c.type === "enum-or-custom") {
    if (typeof value === "string") {
      if (c.values.includes(value) || customShape(value)) {
        return value;
      }
    }
    fail(
      `option ${name} for model ${model} must be one of ${c.values.join(", ")} or a custom value of the form W:H or WIDTHxHEIGHT (got ${JSON.stringify(value)})`,
    );
  }
  if (c.type === "string") {
    if (typeof value !== "string" || value.trim() === "") {
      fail(`option ${name} for model ${model} must be a non-empty string (got ${JSON.stringify(value)})`);
    }
    return value;
  }
  if (c.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      fail(
        `option ${name} for model ${model} must be an integer${rangeText(c)} (got ${JSON.stringify(value)})`,
      );
    }
    if (typeof c.min === "number" && value < c.min) {
      fail(
        `option ${name} for model ${model} must be an integer${rangeText(c)} (got ${JSON.stringify(value)})`,
      );
    }
    if (typeof c.max === "number" && value > c.max) {
      fail(
        `option ${name} for model ${model} must be an integer${rangeText(c)} (got ${JSON.stringify(value)})`,
      );
    }
    return value;
  }
  if (c.type === "boolean") {
    if (typeof value !== "boolean") {
      fail(
        `option ${name} for model ${model} must be a boolean (allowed: true, false) (got ${JSON.stringify(value)})`,
      );
    }
    return value;
  }
  if (c.type === "url-list") {
    if (!Array.isArray(value) || value.length === 0 || value.length > c.max) {
      fail(
        `option ${name} for model ${model} must be an array of 1 to ${c.max} public HTTPS URLs (got ${JSON.stringify(value)})`,
      );
    }
    for (const url of value) {
      if (!isPublicHttpsUrl(url)) {
        fail(
          `option ${name} for model ${model} accepts only public HTTPS URLs (data: URLs and local paths are refused; got ${JSON.stringify(url)})`,
        );
      }
    }
    return value.slice();
  }
  if (c.type === "url") {
    if (!isPublicHttpsUrl(value)) {
      fail(
        `option ${name} for model ${model} must be a public HTTPS URL (data: URLs and local paths are refused; got ${JSON.stringify(value)})`,
      );
    }
    return value;
  }
  fail(`option ${name} for model ${model} has an unsupported control type ${JSON.stringify(c.type)}`);
}

function validateOptions(model, options) {
  const def = defOf(model);
  const names = Object.keys(def.controls);
  for (const key of Object.keys(options)) {
    if (!Object.prototype.hasOwnProperty.call(def.controls, key)) {
      fail(
        `unknown option ${JSON.stringify(key)} for model ${model}; allowed: ${names.length > 0 ? names.join(", ") : "none"}`,
      );
    }
  }
  return def;
}

function build(model, prompt, options) {
  if (!has(model)) {
    fail(
      `unsupported reapi image model ${JSON.stringify(model)}; allowed: ${Object.keys(MODELS).join(", ")}`,
    );
  }
  const text = promptOf(model, prompt);
  const opts = optionsOf(model, options);
  const def = validateOptions(model, opts);
  const body = { model: def.id, prompt: text };
  for (const name of Object.keys(def.controls)) {
    if (opts[name] === undefined) {
      continue;
    }
    const c = def.controls[name];
    const value = validateControl(model, name, c, opts[name]);
    body[c.field] = value;
  }
  if (def.n) {
    body.n = 1;
  }
  return body;
}

function credits(model, options) {
  if (!has(model)) {
    return null;
  }
  const opts = optionsOf(model, options);
  const def = validateOptions(model, opts);
  for (const name of Object.keys(def.controls)) {
    if (opts[name] !== undefined) {
      validateControl(model, name, def.controls[name], opts[name]);
    }
  }

  // Token billed models: no per-image credit count exists in the Pricing section.
  if (model === "mai-image-2.7" || model === "minimax-h3-image") {
    return null;
  }

  const refs = opts.image_urls === undefined ? 0 : opts.image_urls.length;

  if (model === "muse-image-2") {
    const resolution = opts.resolution === undefined ? "1K" : opts.resolution;
    if (resolution === "1K") return 5;
    if (resolution === "2K") return 8;
    // 4MP and auto have no documented price row.
    return null;
  }

  if (model === "doubao-seedream-5-5") {
    const resolution = opts.resolution === undefined ? "2K" : opts.resolution;
    let tier = null;
    if (resolution === "1K") tier = "1k";
    else if (resolution === "2K") tier = "2k";
    else if (resolution === "2880x2880" || resolution === "3840x2160" || resolution === "2160x3840") tier = "4k";
    else return null;
    if (refs > 0) {
      return tier === "1k" ? 24 : tier === "2k" ? 37 : 74;
    }
    return tier === "1k" ? 17 : tier === "2k" ? 30 : 68;
  }

  if (model === "doubao-seedream-5-0-pro") {
    const resolution = opts.resolution === undefined ? "1K" : opts.resolution;
    let tier = null;
    if (resolution === "1K") tier = "1k";
    else if (resolution === "2K") tier = "2k";
    else return null;
    const nsfw = opts.content_filter === false;
    if (tier === "1k") return nsfw ? 34 : 32;
    return nsfw ? 67 : 63;
  }

  if (model === "flux-3.1-image") {
    const mode = opts.mode === undefined ? "quality" : opts.mode;
    const resolution = opts.resolution === undefined ? "1MP" : opts.resolution;
    const quality = {
      "1MP": 44, "2MP": 62, "4MP": 88, "8MP": 191, "12MP": 297, "16MP": 410,
    };
    const fast = {
      "1MP": 22, "2MP": 36, "4MP": 59, "8MP": 97, "12MP": 131, "16MP": 161,
    };
    return (mode === "fast" ? fast : quality)[resolution];
  }

  if (model === "qwen-image-3.0") {
    return 24 + 3 * refs;
  }

  if (model === "qwen-image-3.0-pro") {
    const resolution = opts.resolution === undefined ? "1K" : opts.resolution;
    return (resolution === "2K" ? 69 : 35) + 3 * refs;
  }

  if (model === "grok-imagine-image-2-0") {
    return 18;
  }

  if (model === "grok-imagine-image-2.0-official") {
    const resolution = opts.resolution === undefined ? "quality" : opts.resolution;
    const quality = opts.quality === undefined ? "medium" : opts.quality;
    if (resolution === "1k") return quality === "low" ? 17 : 25;
    if (resolution === "2k") return quality === "low" ? 25 : 33;
    // The documented default resolution "quality" has no price row.
    return null;
  }

  if (model === "z-image-pro") {
    return 20;
  }

  if (model === "flux-kontext-pro") {
    return 36;
  }

  if (model === "flux-kontext-max") {
    return 71;
  }

  return null;
}

module.exports = {
  MODELS: MODELS,
  has: has,
  build: build,
  credits: credits,
  validateControl: validateControl,
};
