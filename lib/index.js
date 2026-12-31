import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { constants, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

//#region src/host/errors.ts
var StudioError = class extends Error {
	name = "ImageStudioError";
	code;
	status;
	constructor(code, message, status = 400, options) {
		super(message, options);
		this.code = code;
		this.status = status;
	}
};
function invariant(condition, code, message, status = 400) {
	if (!condition) throw new StudioError(code, message, status);
}
/** Only errors created at a public boundary are allowed to carry detail. */
function publicError(error) {
	if (error instanceof StudioError) return {
		code: error.code,
		message: error.message,
		status: error.status
	};
	if (error instanceof Error && error.name === "AbortError") return {
		code: "ABORTED",
		message: "The operation was cancelled.",
		status: 499
	};
	return {
		code: "INTERNAL_ERROR",
		message: "Image Studio could not complete the operation.",
		status: 500
	};
}
/**
* Provider bodies are optional diagnostics, never a trusted source of safe text.
* Remove credentials, authorization values and credential-shaped JSON before use.
*/
function sanitizeDiagnostic(input, secrets = []) {
	let text = input.slice(0, 1e3);
	for (const secret of secrets) if (secret) text = text.split(secret).join("[redacted]");
	return text.replace(/(authorization\s*[:=]\s*)([^\s,;]+)/gi, "$1[redacted]").replace(/((?:api[_-]?key|access[_-]?token|token|secret)\s*["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, "$1[redacted]").replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]").replace(/\s+/g, " ").trim().slice(0, 500);
}

//#endregion
//#region src/host/confirm.ts
/** How long an issued confirmation token stays usable. */
const CONFIRMATION_TTL_MS = 600 * 1e3;
/** Upper bound on outstanding tokens, so a chatty agent cannot grow the map without limit. */
const MAX_PENDING = 128;
function canonicalValue(value) {
	if (Array.isArray(value)) return value.map(canonicalValue);
	if (value !== null && typeof value === "object") {
		const record = value;
		return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonicalValue(record[key])]));
	}
	return value;
}
function referenceKey(reference) {
	const base = { type: reference.type };
	if (reference.role !== void 0) base.role = reference.role;
	if (reference.type === "message") {
		base.messageId = reference.messageId;
		if (reference.attachmentId !== void 0) base.attachmentId = reference.attachmentId;
	}
	if (reference.type === "gallery") base.id = reference.id;
	if (reference.type === "upload") {
		base.name = reference.name;
		base.mediaType = reference.mediaType;
		base.sha256 = createHash("sha256").update(reference.data).digest("hex");
	}
	return base;
}
/** Stable identity of the attachments actually selected, after expanding dynamic refs. */
function resolvedReferenceFingerprint(references) {
	return JSON.stringify(references.map((reference) => ({
		label: reference.label,
		mediaType: reference.mediaType,
		role: reference.role ?? null,
		sha256: createHash("sha256").update(reference.data).digest("hex")
	})));
}
/**
* Exact-argument fingerprint. A confirmation covers the request the user was shown:
* any change to model, prompt, parameters, or references produces a different value,
* so a token cannot be widened into a different, unseen generation.
*
* The fingerprint is built from the *resolved* request, not the raw one: a request that
* omits `modelId` uses the default model, so switching the default (or editing any other
* configuration) must invalidate a token issued before the switch. `context` supplies the
* resolved model/provider, the fully validated parameters, and the config version.
*/
function requestFingerprint(request, context) {
	const params = context?.params ?? request.params ?? {};
	return JSON.stringify(canonicalValue({
		modelId: context?.modelId ?? request.modelId ?? null,
		prompt: request.prompt,
		params,
		references: (request.references ?? []).map(referenceKey),
		...context ? {
			providerId: context.providerId,
			configVersion: context.configVersion,
			resolvedReferences: resolvedReferenceFingerprint(context.resolvedReferences ?? [])
		} : {}
	}));
}
/**
* One-time confirmation tokens for the `always` autonomy policy.
*
* The first call answers with a token and never reaches a provider. A later call
* that repeats the identical request is admitted exactly once; the token is then
* spent, so a retry loop cannot keep generating from one approval.
*/
var ConfirmationLedger = class {
	pending = /* @__PURE__ */ new Map();
	now;
	constructor(options = {}) {
		this.now = options.now ?? Date.now;
	}
	prune(now) {
		for (const [token, entry] of this.pending) if (entry.expiresAt <= now) this.pending.delete(token);
		while (this.pending.size > MAX_PENDING) {
			const oldest = this.pending.keys().next();
			if (oldest.done === true) break;
			this.pending.delete(oldest.value);
		}
	}
	/** Mint a token for a request that is waiting for explicit user confirmation. */
	issue(input) {
		const now = this.now();
		this.prune(now);
		const token = randomBytes(24).toString("base64url");
		const expiresAt = now + CONFIRMATION_TTL_MS;
		this.pending.set(token, {
			fingerprint: input.fingerprint,
			...input.sessionId !== void 0 ? { sessionId: input.sessionId } : {},
			expiresAt
		});
		return {
			token,
			expiresAt
		};
	}
	/** Spend a token, requiring the same arguments and the same session it was issued for. */
	consume(input) {
		const entry = this.pending.get(input.token);
		if (entry === void 0) throw new StudioError("CONFIRMATION_REQUIRED", "This confirmation token is unknown or was already used. Ask the user again before generating.", 409);
		if (entry.expiresAt <= this.now()) {
			this.pending.delete(input.token);
			throw new StudioError("CONFIRMATION_EXPIRED", "The confirmation token expired before the user answered. Ask the user again.", 409);
		}
		this.pending.delete(input.token);
		if (entry.sessionId !== input.sessionId) throw new StudioError("CONFIRMATION_MISMATCH", "The confirmation token was issued for a different session.", 409);
		if (entry.fingerprint !== input.fingerprint) throw new StudioError("CONFIRMATION_MISMATCH", "The confirmed request differs from the one shown to the user, so a new confirmation is required.", 409);
	}
};

//#endregion
//#region src/host/image.ts
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_IMAGES_PER_RESPONSE = 16;
function positiveDimension(value, label) {
	invariant(Number.isInteger(value) && value > 0 && value <= 1e6, "INVALID_IMAGE", `Invalid image ${label}.`, 422);
	return value;
}
function jpegDimensions(data) {
	let offset = 2;
	while (offset + 3 < data.length) {
		if (data[offset] !== 255) {
			offset += 1;
			continue;
		}
		while (data[offset] === 255) offset += 1;
		const marker = data[offset++];
		if (marker === void 0 || marker === 217 || marker === 218) break;
		if (marker === 1 || marker >= 208 && marker <= 215) continue;
		invariant(offset + 1 < data.length, "INVALID_IMAGE", "The JPEG metadata is truncated.", 422);
		const length = data[offset] << 8 | data[offset + 1];
		invariant(length >= 2 && offset + length <= data.length, "INVALID_IMAGE", "The JPEG metadata is invalid.", 422);
		if (marker >= 192 && marker <= 195 || marker >= 197 && marker <= 199 || marker >= 201 && marker <= 203 || marker >= 205 && marker <= 207) {
			invariant(length >= 7, "INVALID_IMAGE", "The JPEG frame is truncated.", 422);
			return {
				height: positiveDimension(data[offset + 3] << 8 | data[offset + 4], "height"),
				width: positiveDimension(data[offset + 5] << 8 | data[offset + 6], "width")
			};
		}
		offset += length;
	}
	throw new StudioError("INVALID_IMAGE", "The JPEG dimensions could not be read.", 422);
}
function webpDimensions(data) {
	let offset = 12;
	while (offset + 8 <= data.length) {
		const tag = Buffer.from(data.subarray(offset, offset + 4)).toString("ascii");
		const length = Buffer.from(data.subarray(offset + 4, offset + 8)).readUInt32LE(0);
		const start = offset + 8;
		invariant(start + length <= data.length, "INVALID_IMAGE", "The WebP chunk is truncated.", 422);
		if (tag === "VP8X") {
			invariant(length >= 10, "INVALID_IMAGE", "The WebP canvas is truncated.", 422);
			return {
				width: positiveDimension(1 + data[start + 4] + (data[start + 5] << 8) + (data[start + 6] << 16), "width"),
				height: positiveDimension(1 + data[start + 7] + (data[start + 8] << 8) + (data[start + 9] << 16), "height")
			};
		}
		if (tag === "VP8L") {
			invariant(length >= 5 && data[start] === 47, "INVALID_IMAGE", "The WebP lossless header is invalid.", 422);
			const bits = (data[start + 1] | data[start + 2] << 8 | data[start + 3] << 16 | data[start + 4] << 24) >>> 0;
			return {
				width: positiveDimension((bits & 16383) + 1, "width"),
				height: positiveDimension((bits >>> 14 & 16383) + 1, "height")
			};
		}
		if (tag === "VP8 ") {
			invariant(length >= 10 && data[start + 3] === 157 && data[start + 4] === 1 && data[start + 5] === 42, "INVALID_IMAGE", "The WebP lossy header is invalid.", 422);
			return {
				width: positiveDimension((data[start + 6] | data[start + 7] << 8) & 16383, "width"),
				height: positiveDimension((data[start + 8] | data[start + 9] << 8) & 16383, "height")
			};
		}
		offset = start + length + length % 2;
	}
	throw new StudioError("INVALID_IMAGE", "The WebP dimensions could not be read.", 422);
}
/** Detects bytes, not filenames or server-provided MIME claims. */
function detectImage(value, maxBytes = MAX_IMAGE_BYTES) {
	invariant(value.byteLength > 0, "INVALID_IMAGE", "The image is empty.", 422);
	invariant(value.byteLength <= maxBytes, "IMAGE_TOO_LARGE", `Image exceeds the ${maxBytes}-byte limit.`, 413);
	const data = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
	if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([
		137,
		80,
		78,
		71,
		13,
		10,
		26,
		10
	])) && data.subarray(12, 16).toString("ascii") === "IHDR") return {
		mediaType: "image/png",
		extension: "png",
		width: positiveDimension(data.readUInt32BE(16), "width"),
		height: positiveDimension(data.readUInt32BE(20), "height")
	};
	if (data.length >= 10 && data[0] === 255 && data[1] === 216 && data[2] === 255) return {
		mediaType: "image/jpeg",
		extension: "jpg",
		...jpegDimensions(data)
	};
	if (data.length >= 10 && (data.subarray(0, 6).toString("ascii") === "GIF87a" || data.subarray(0, 6).toString("ascii") === "GIF89a")) return {
		mediaType: "image/gif",
		extension: "gif",
		width: positiveDimension(data.readUInt16LE(6), "width"),
		height: positiveDimension(data.readUInt16LE(8), "height")
	};
	if (data.length >= 30 && data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return {
		mediaType: "image/webp",
		extension: "webp",
		...webpDimensions(data)
	};
	throw new StudioError("INVALID_IMAGE", "The response is not a supported PNG, JPEG, WebP, or GIF image.", 422);
}
function decodeBase64(input, maxBytes = MAX_IMAGE_BYTES) {
	invariant(typeof input === "string" && input.length > 0, "INVALID_BASE64", "Image Base64 data is required.", 422);
	const compact = input.replace(/\s+/g, "");
	invariant(/^[A-Za-z0-9+/]*={0,2}$/.test(compact) && compact.length % 4 === 0, "INVALID_BASE64", "Image Base64 data is malformed.", 422);
	invariant(compact.length <= Math.ceil(maxBytes / 3) * 4 + 4, "IMAGE_TOO_LARGE", "Encoded image exceeds the byte limit.", 413);
	const data = Buffer.from(compact, "base64");
	invariant(data.byteLength <= maxBytes, "IMAGE_TOO_LARGE", "Decoded image exceeds the byte limit.", 413);
	invariant(data.toString("base64").replace(/=+$/, "") === compact.replace(/=+$/, ""), "INVALID_BASE64", "Image Base64 data is not canonical.", 422);
	return data;
}
function decodeDataUrl(input, maxBytes = MAX_IMAGE_BYTES) {
	const match = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(input);
	invariant(match && match[2], "INVALID_DATA_URL", "Only Base64 image Data URLs are supported.", 422);
	return {
		data: decodeBase64(match[3], maxBytes),
		declaredType: match[1]?.toLowerCase()
	};
}

//#endregion
//#region src/host/paths.ts
const unsafePathSegments = new Set([
	"__proto__",
	"prototype",
	"constructor"
]);
function dataPathSegments(value) {
	invariant(typeof value === "string" && value.trim().length > 0, "INVALID_PATH", "A non-empty data path is required.");
	const segments = (value.startsWith("$.") ? value.slice(2) : value).replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
	invariant(segments.length > 0 && segments.every((part) => !unsafePathSegments.has(part)), "INVALID_PATH", "The data path is unsafe.");
	return segments;
}
function getDataPath(root, path) {
	let value = root;
	for (const segment of dataPathSegments(path)) {
		if (value === null || typeof value !== "object") return void 0;
		if (Array.isArray(value)) {
			if (!/^\d+$/.test(segment)) return void 0;
			value = value[Number(segment)];
		} else {
			if (!Object.hasOwn(value, segment)) return void 0;
			value = value[segment];
		}
	}
	return value;
}
function setDataPath(root, path, value) {
	const segments = dataPathSegments(path);
	let target = root;
	for (let index = 0; index < segments.length - 1; index += 1) {
		const key = segments[index];
		const existing = target[key];
		if (existing === void 0 || existing === null) target[key] = /^\d+$/.test(segments[index + 1]) ? [] : {};
		else if (typeof existing !== "object" || Array.isArray(existing)) {
			if (typeof existing !== "object") throw new TypeError(`Cannot assign nested field ${path}.`);
		}
		target = target[key];
	}
	target[segments.at(-1)] = value;
}
function safeFileName(fileName) {
	invariant(typeof fileName === "string" && fileName.length > 0 && fileName.length <= 255, "INVALID_FILE_NAME", "Invalid image filename.");
	invariant(fileName !== "." && fileName !== ".." && !/[/\\:\u0000-\u001f]/.test(fileName) && !/[. ]$/.test(fileName), "INVALID_FILE_NAME", "Image filename must be one safe direct child name.", 403);
}
function directChild(directory, fileName) {
	safeFileName(fileName);
	const base = path.resolve(directory);
	const candidate = path.resolve(base, fileName);
	invariant(path.relative(base, candidate) === fileName && path.dirname(candidate) === base, "PATH_TRAVERSAL", "Image path is outside the gallery directory.", 403);
	return candidate;
}
function samePath(left, right) {
	return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
/** Reject symlinks as well as lexical traversal for gallery media. */
async function verifiedDirectChild(directory, fileName) {
	const candidate = directChild(directory, fileName);
	const [realDirectory, realCandidate] = await Promise.all([realpath(directory), realpath(candidate)]);
	invariant(samePath(realDirectory, path.resolve(directory)) && samePath(realCandidate, candidate), "PATH_TRAVERSAL", "Only direct, non-symlink gallery files are accessible.", 403);
	return candidate;
}

//#endregion
//#region src/host/network.ts
/** Redirect hops a guarded image download may follow before it is refused. */
const MAX_IMAGE_REDIRECTS = 5;
function ipv4Blocked(parts) {
	const [a, b] = parts;
	if (a === 0) return true;
	if (a === 10) return true;
	if (a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 192 && b === 0 && parts[2] === 0) return true;
	if (a === 198 && (b === 18 || b === 19)) return true;
	if (a >= 224) return true;
	return false;
}
/** Expand an IPv6 literal into its eight 16-bit groups, or undefined when malformed. */
function ipv6Groups(address) {
	let text = address;
	const zoneAt = text.indexOf("%");
	if (zoneAt !== -1) text = text.slice(0, zoneAt);
	const halves = text.split("::");
	if (halves.length > 2) return void 0;
	const parse = (part) => {
		if (part === "") return [];
		const groups = [];
		for (const piece of part.split(":")) {
			if (/^\d+\.\d+\.\d+\.\d+$/.test(piece)) {
				const octets = piece.split(".").map(Number);
				if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return void 0;
				groups.push(octets[0] << 8 | octets[1], octets[2] << 8 | octets[3]);
				continue;
			}
			if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return void 0;
			groups.push(parseInt(piece, 16));
		}
		return groups;
	};
	const head = parse(halves[0]);
	const tail = halves.length === 2 ? parse(halves[1]) : [];
	if (head === void 0 || tail === void 0) return void 0;
	if (halves.length === 1) return head.length === 8 ? head : void 0;
	const missing = 8 - head.length - tail.length;
	if (missing < 0) return void 0;
	return [
		...head,
		...Array(missing).fill(0),
		...tail
	];
}
function ipv6Blocked(groups) {
	const [g0, g1] = groups;
	const allZeroPrefix = groups.slice(0, 5).every((group) => group === 0);
	if (allZeroPrefix && g1 === 0) return true;
	if (allZeroPrefix && g1 === 65535) return ipv4Blocked([
		groups[6] >> 8,
		groups[6] & 255,
		groups[7] >> 8,
		groups[7] & 255
	]);
	if ((g0 & 65024) === 64512) return true;
	if ((g0 & 65472) === 65152) return true;
	if ((g0 & 65472) === 65216) return true;
	if ((g0 & 65280) === 65280) return true;
	if (g0 === 100 && g1 === 65435) return true;
	if (g0 === 8193 && g1 === 3512) return true;
	return false;
}
/** True for loopback, LAN, link-local, CGNAT, multicast and other non-public addresses. */
function isPrivateAddress(address) {
	const family = isIP(address);
	if (family === 4) {
		const parts = address.split(".").map(Number);
		if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
		return ipv4Blocked(parts);
	}
	if (family === 6) {
		const groups = ipv6Groups(address);
		return groups === void 0 ? true : ipv6Blocked(groups);
	}
	return true;
}
function privateAddressError(host) {
	return new StudioError("PRIVATE_IMAGE_URL", `Refusing to download an image from a private, loopback, or reserved address (${host}). Enable allowPrivateImageDownloads for this provider only when a local image service is intended.`, 403);
}
function stripBrackets(hostname) {
	return hostname.replace(/^\[|\]$/g, "");
}
function assertDownloadUrl(url) {
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new StudioError("INVALID_PROVIDER_RESPONSE", "Image URL must use HTTP or HTTPS.", 422);
	if (url.username || url.password) throw new StudioError("INVALID_PROVIDER_RESPONSE", "Image URL cannot embed credentials.", 422);
}
const systemAddressLookup = async (hostname, options) => {
	return (await lookup(hostname, options)).map((answer) => ({
		address: answer.address,
		family: answer.family
	}));
};
/** The resolver itself cannot be cancelled; stop awaiting it and always remove listeners. */
async function resolveWithDeadline(hostname, lookupImpl, options) {
	options.signal?.throwIfAborted();
	let onAbort;
	let timer;
	const cancellation = new Promise((_resolve, reject) => {
		onAbort = () => reject(options.signal?.reason ?? new DOMException("The operation was cancelled.", "AbortError"));
		options.signal?.addEventListener("abort", onAbort, { once: true });
		if (options.timeoutMs !== void 0) timer = setTimeout(() => reject(new DOMException("Image URL resolution timed out.", "TimeoutError")), options.timeoutMs);
	});
	try {
		return await Promise.race([Promise.resolve().then(() => lookupImpl(hostname, {
			all: true,
			verbatim: true
		})), cancellation]);
	} finally {
		if (timer !== void 0) clearTimeout(timer);
		if (onAbort) options.signal?.removeEventListener("abort", onAbort);
	}
}
/**
* Resolve a download target and decide which addresses may be connected to.
*
* The returned list is the *only* set a connection may use: the caller passes it to
* `createPinnedLookup`, so the address that was checked is the address actually dialed.
* There is deliberately no second DNS lookup between validation and connect, which is the
* DNS-rebinding window a check-then-fetch design leaves open.
*/
async function resolveValidatedAddresses(hostname, allowPrivate, lookupImpl = systemAddressLookup, options = {}) {
	const host = stripBrackets(hostname);
	options.signal?.throwIfAborted();
	const literalFamily = isIP(host);
	if (literalFamily !== 0) {
		if (!allowPrivate && isPrivateAddress(host)) throw privateAddressError(host);
		return [{
			address: host,
			family: literalFamily
		}];
	}
	let addresses;
	try {
		addresses = await resolveWithDeadline(host, lookupImpl, options);
	} catch (error) {
		if (options.signal?.aborted) throw options.signal.reason ?? new DOMException("The operation was cancelled.", "AbortError");
		if (error instanceof DOMException && error.name === "TimeoutError") throw new StudioError("UPSTREAM_TIMEOUT", "Image URL resolution timed out.", 408, { cause: error });
		throw new StudioError("UPSTREAM_REQUEST_FAILED", `Image URL host could not be resolved: ${host}.`, 502, { cause: error });
	}
	if (addresses.length === 0) throw new StudioError("UPSTREAM_REQUEST_FAILED", `Image URL host did not resolve: ${host}.`, 502);
	if (!allowPrivate) {
		for (const entry of addresses) if (isPrivateAddress(entry.address)) throw privateAddressError(host);
	}
	return addresses;
}
/**
* A `node:net` lookup callback that only ever answers with already-validated addresses.
* Node calls it while connecting, and it never consults DNS itself, so a resolver that
* answers differently on the second query cannot redirect the connection.
*/
function createPinnedLookup(addresses) {
	return (_hostname, options, callback) => {
		const family = typeof options.family === "number" ? options.family : options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : void 0;
		const candidates = family === void 0 ? addresses : addresses.filter((entry) => entry.family === family);
		if (candidates.length === 0) {
			callback(Object.assign(/* @__PURE__ */ new Error("No validated address is available for this host."), { code: "ENOTFOUND" }));
			return;
		}
		if (options.all) callback(null, candidates.map((entry) => ({ ...entry })));
		else callback(null, candidates[0].address, candidates[0].family);
	};
}
async function readNodeStreamLimited(response, cap, strict) {
	const chunks = [];
	let total = 0;
	try {
		for await (const chunk of response) {
			const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			total += bytes.byteLength;
			if (total > cap) {
				if (strict) throw new StudioError("RESPONSE_TOO_LARGE", `Provider response exceeds the ${cap}-byte limit.`, 413);
				chunks.push(bytes.subarray(0, bytes.byteLength - (total - cap)));
				total = cap;
				break;
			}
			chunks.push(bytes);
		}
	} finally {
		response.destroy();
	}
	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}
/**
* One guarded, unredirected image GET.
*
* DNS answers are validated once per hop and the connection is pinned to exactly those
* addresses through node:http(s)'s `lookup` hook; TLS still verifies the certificate against
* the URL hostname because the real hostname (not the IP) is used for Host/SNI. Response size
* limits, the per-download timeout, abort propagation and redirect handling are preserved
* from the previous fetch-based downloader; redirects are not followed here, the caller
* re-runs this function per hop so every hop is validated again.
*/
async function requestImageHop(url, options) {
	assertDownloadUrl(url);
	options.signal?.throwIfAborted();
	const hostname = stripBrackets(url.hostname);
	const addresses = await resolveValidatedAddresses(hostname, options.allowPrivate, options.lookupImpl, {
		...options.signal !== void 0 ? { signal: options.signal } : {},
		timeoutMs: options.timeoutMs
	});
	options.signal?.throwIfAborted();
	const transport = url.protocol === "https:" ? https : http;
	return await new Promise((resolve, reject) => {
		let settled = false;
		let timedOut = false;
		const request = transport.request({
			protocol: url.protocol,
			hostname,
			port: url.port || void 0,
			path: `${url.pathname || "/"}${url.search}`,
			method: "GET",
			headers: { accept: "*/*" },
			lookup: createPinnedLookup(addresses),
			signal: options.signal
		});
		const timer = setTimeout(() => {
			timedOut = true;
			request.destroy(/* @__PURE__ */ new Error("Image download timed out."));
		}, options.timeoutMs);
		const finish = (action) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			action();
		};
		const fail = (error) => finish(() => reject(error));
		const succeed = (value) => finish(() => resolve(value));
		request.on("error", (error) => {
			if (timedOut) fail(new StudioError("UPSTREAM_TIMEOUT", `Image download exceeded ${options.timeoutMs} ms.`, 408, { cause: error }));
			else if (options.signal?.aborted) fail(options.signal.reason ?? new DOMException("The operation was cancelled.", "AbortError"));
			else fail(error);
		});
		request.on("response", (response) => {
			const status = response.statusCode ?? 0;
			const headers = response.headers;
			if (status >= 300 && status < 400) {
				const location = typeof headers.location === "string" ? headers.location : void 0;
				response.destroy();
				response.on("error", () => void 0);
				succeed({
					status,
					...location !== void 0 ? { location } : {},
					bytes: new Uint8Array()
				});
				return;
			}
			const declared = Number(headers["content-length"]);
			if (status < 400 && Number.isFinite(declared) && declared > options.maxBytes) {
				response.destroy();
				fail(new StudioError("RESPONSE_TOO_LARGE", `Provider response exceeds the ${options.maxBytes}-byte limit.`, 413));
				return;
			}
			(async () => {
				try {
					succeed({
						status,
						bytes: status >= 400 ? await readNodeStreamLimited(response, Math.min(options.maxBytes, 64 * 1024), false) : await readNodeStreamLimited(response, options.maxBytes, true),
						...typeof headers["content-type"] === "string" ? { contentType: headers["content-type"] } : {}
					});
				} catch (error) {
					if (options.signal?.aborted) fail(options.signal.reason ?? new DOMException("The operation was cancelled.", "AbortError"));
					else if (timedOut) fail(new StudioError("UPSTREAM_TIMEOUT", `Image download exceeded ${options.timeoutMs} ms.`, 408, { cause: error }));
					else fail(error);
				}
			})();
		});
		request.end();
	});
}
/**
* Refuse a provider-returned image URL that resolves to a non-public address.
* Every redirect hop passes through here again, so a public URL cannot bounce to loopback.
*/
async function assertPublicDownloadTarget(url, allowPrivate, lookupImpl) {
	if (allowPrivate) {
		assertDownloadUrl(url);
		return;
	}
	assertDownloadUrl(url);
	await resolveValidatedAddresses(stripBrackets(url.hostname), false, lookupImpl);
}

//#endregion
//#region src/host/validation.ts
function isRecord$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function objectInput(value, label = "Request body") {
	invariant(isRecord$1(value), "INVALID_INPUT", `${label} must be a JSON object.`);
	return value;
}
function requiredString(value, label, maxLength = 512) {
	invariant(typeof value === "string" && value.trim().length > 0 && value.length <= maxLength, "INVALID_INPUT", `${label} must be a non-empty string of at most ${maxLength} characters.`);
	return value.trim();
}
function optionalString(value, label, maxLength = 8192) {
	if (value === void 0) return void 0;
	invariant(typeof value === "string" && value.length <= maxLength && !/[\r\n\u0000]/.test(value), "INVALID_INPUT", `${label} is invalid.`);
	return value;
}
function id(value, label) {
	const result = requiredString(value, label, 128);
	invariant(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(result), "INVALID_INPUT", `${label} contains unsupported characters.`);
	return result;
}
function boolean(value, label) {
	invariant(typeof value === "boolean", "INVALID_INPUT", `${label} must be boolean.`);
	return value;
}
function timeout(value) {
	if (value === void 0) return void 0;
	invariant(typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 6e5, "INVALID_INPUT", "timeoutMs must be between 1 and 600000 milliseconds.");
	return Math.floor(value);
}
function httpUrl(value) {
	const text = requiredString(value, "baseUrl", 4096);
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new StudioError("INVALID_INPUT", "baseUrl must be a valid absolute HTTP(S) URL.");
	}
	invariant((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && !url.hash, "INVALID_INPUT", "baseUrl must be an HTTP(S) URL without embedded credentials or a fragment.");
	return text.replace(/\/+$/, "");
}
function headerName(value, label) {
	const name = requiredString(value, label, 128);
	invariant(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !/^(?:host|content-length|connection)$/i.test(name), "INVALID_INPUT", `${label} is not an allowed HTTP header name.`);
	return name;
}
function normalizeProvider(input, existing) {
	const value = objectInput(input, "Provider");
	const providerId = existing?.id ?? id(value.id, "Provider id");
	if (value.id !== void 0) invariant(value.id === providerId, "INVALID_INPUT", "Provider id cannot be changed.");
	const authIn = value.authIn ?? existing?.authIn ?? "header";
	invariant(authIn === "header" || authIn === "query", "INVALID_INPUT", "authIn must be header or query.");
	const headersInput = value.headers === void 0 ? existing?.headers : value.headers;
	let headers;
	if (headersInput !== void 0) {
		const record = objectInput(headersInput, "Provider headers");
		headers = {};
		for (const [key, headerValue] of Object.entries(record)) {
			const name = headerName(key, "Custom header name");
			headers[name] = optionalString(headerValue, `Header ${name}`, 8192) ?? "";
		}
	}
	const apiKey = value.apiKey === void 0 ? existing?.apiKey : optionalString(value.apiKey, "apiKey", 8192);
	const provider = {
		id: providerId,
		name: requiredString(value.name ?? existing?.name, "Provider name", 256),
		protocol: value.protocol ?? existing?.protocol,
		baseUrl: httpUrl(value.baseUrl ?? existing?.baseUrl),
		enabled: value.enabled === void 0 ? existing?.enabled ?? true : boolean(value.enabled, "Provider enabled"),
		authIn,
		...apiKey ? { apiKey } : {},
		...headers && Object.keys(headers).length ? { headers } : {}
	};
	invariant(provider.protocol === "openai-images" || provider.protocol === "http-template", "INVALID_INPUT", "Provider protocol must be openai-images or http-template.");
	const authHeader = value.authHeader === void 0 ? existing?.authHeader : value.authHeader;
	const authScheme = value.authScheme === void 0 ? existing?.authScheme : value.authScheme;
	const authQueryName = value.authQueryName === void 0 ? existing?.authQueryName : value.authQueryName;
	if (provider.authIn === "header") {
		provider.authHeader = authHeader === void 0 ? "Authorization" : headerName(authHeader, "authHeader");
		provider.authScheme = authScheme === void 0 ? "Bearer" : optionalString(authScheme, "authScheme", 128) ?? "";
		delete provider.authQueryName;
	} else {
		provider.authQueryName = requiredString(authQueryName ?? "key", "authQueryName", 128);
		invariant(/^[A-Za-z0-9_.-]+$/.test(provider.authQueryName), "INVALID_INPUT", "authQueryName contains unsupported characters.");
		delete provider.authHeader;
		delete provider.authScheme;
	}
	const timeoutMs = timeout(value.timeoutMs === void 0 ? existing?.timeoutMs : value.timeoutMs);
	if (timeoutMs !== void 0) provider.timeoutMs = timeoutMs;
	const allowPrivate = value.allowPrivateImageDownloads === void 0 ? existing?.allowPrivateImageDownloads : boolean(value.allowPrivateImageDownloads, "allowPrivateImageDownloads");
	if (allowPrivate !== void 0) provider.allowPrivateImageDownloads = allowPrivate;
	return provider;
}
function parameterOption(input) {
	const value = objectInput(input, "Parameter option");
	const optionValue = value.value;
	invariant([
		"string",
		"number",
		"boolean"
	].includes(typeof optionValue) && (typeof optionValue !== "number" || Number.isFinite(optionValue)), "INVALID_INPUT", "Invalid parameter option value.");
	return {
		label: requiredString(value.label, "Option label", 256),
		value: optionValue
	};
}
function parameterField(input) {
	const value = objectInput(input, "Parameter field");
	const type = value.type;
	invariant([
		"text",
		"textarea",
		"number",
		"integer",
		"boolean",
		"select",
		"size"
	].includes(String(type)), "INVALID_INPUT", "Unsupported parameter field type.");
	const key = id(value.key, "Parameter key");
	const apiName = requiredString(value.apiName ?? key, `apiName for ${key}`, 512);
	dataPathSegments(apiName);
	const field = {
		key,
		apiName,
		label: requiredString(value.label ?? key, `Label for ${key}`, 256),
		type
	};
	for (const name of ["required", "advanced"]) if (value[name] !== void 0) field[name] = boolean(value[name], name);
	for (const name of ["description", "placeholder"]) {
		const text = optionalString(value[name], name, 4096);
		if (text !== void 0) field[name] = text;
	}
	if (value.options !== void 0) {
		invariant(Array.isArray(value.options), "INVALID_INPUT", `Options for ${key} must be an array.`);
		field.options = value.options.map(parameterOption);
	}
	if (field.type === "select") invariant(field.options && field.options.length > 0, "INVALID_INPUT", `Select field ${key} needs options.`);
	for (const name of [
		"min",
		"max",
		"step"
	]) if (value[name] !== void 0) {
		invariant(typeof value[name] === "number" && Number.isFinite(value[name]), "INVALID_INPUT", `${name} for ${key} must be finite.`);
		field[name] = value[name];
	}
	if (field.step !== void 0) invariant(field.step > 0, "INVALID_INPUT", `Step for ${key} must be positive.`);
	if (field.min !== void 0 && field.max !== void 0) invariant(field.min <= field.max, "INVALID_INPUT", `Range for ${key} is invalid.`);
	if (value.defaultValue !== void 0) field.defaultValue = validateParameterValue(field, value.defaultValue);
	return field;
}
function validateParameterValue(field, input) {
	const value = input;
	switch (field.type) {
		case "number":
		case "integer":
			invariant(typeof value === "number" && Number.isFinite(value), "INVALID_PARAMS", `${field.key} must be a finite number.`);
			if (field.type === "integer") invariant(Number.isSafeInteger(value), "INVALID_PARAMS", `${field.key} must be a safe integer.`);
			if (field.min !== void 0) invariant(value >= field.min, "INVALID_PARAMS", `${field.key} is below its minimum.`);
			if (field.max !== void 0) invariant(value <= field.max, "INVALID_PARAMS", `${field.key} exceeds its maximum.`);
			if (field.step !== void 0) {
				const steps = (value - (field.min ?? 0)) / field.step;
				invariant(Math.abs(steps - Math.round(steps)) < 1e-8, "INVALID_PARAMS", `${field.key} does not match its step.`);
			}
			break;
		case "boolean":
			invariant(typeof value === "boolean", "INVALID_PARAMS", `${field.key} must be boolean.`);
			break;
		default:
			invariant(typeof value === "string" && value.length <= 32768, "INVALID_PARAMS", `${field.key} must be a string.`);
			if (field.type === "size") invariant(value.trim().length > 0 && value.length <= 128, "INVALID_PARAMS", `${field.key} must be a non-empty size.`);
			break;
	}
	if (field.options) invariant(field.options.some((option) => option.value === value), "INVALID_PARAMS", `${field.key} is not an allowed option.`);
	return value;
}
function validateParams(model, input) {
	const supplied = input === void 0 ? {} : objectInput(input, "params");
	const fields = new Map(model.fields.map((field) => [field.key, field]));
	for (const key of Object.keys(supplied)) invariant(fields.has(key), "INVALID_PARAMS", `Unknown model parameter: ${key}.`);
	const result = {};
	for (const field of model.fields) {
		const value = supplied[field.key] === void 0 ? field.defaultValue : supplied[field.key];
		if (value === void 0 || value === null || value === "") {
			invariant(!field.required, "INVALID_PARAMS", `Missing required model parameter: ${field.key}.`);
			continue;
		}
		result[field.key] = validateParameterValue(field, value);
	}
	return result;
}
function referenceConfig(input) {
	const value = input === void 0 ? {} : objectInput(input, "reference");
	const mode = value.mode ?? "none";
	invariant([
		"none",
		"data-url",
		"base64",
		"image-url-objects",
		"multipart"
	].includes(String(mode)), "INVALID_INPUT", "Unsupported reference mode.");
	const reference = { mode };
	if (value.multiple !== void 0) reference.multiple = boolean(value.multiple, "reference.multiple");
	if (value.maxImages !== void 0) {
		invariant(Number.isSafeInteger(value.maxImages) && value.maxImages >= 1 && value.maxImages <= 20, "INVALID_INPUT", "reference.maxImages must be an integer between 1 and 20.");
		reference.maxImages = value.maxImages;
	}
	for (const name of ["field", "editEndpoint"]) {
		const text = optionalString(value[name], name, 4096);
		if (text) reference[name] = text;
	}
	if (reference.field) dataPathSegments(reference.field);
	return reference;
}
function responseConfig(input) {
	if (input === void 0) return void 0;
	const value = objectInput(input, "response");
	const response = {};
	if (value.type !== void 0) {
		invariant([
			"json",
			"binary",
			"markdown"
		].includes(String(value.type)), "INVALID_INPUT", "response.type must be json, binary, or markdown.");
		response.type = value.type;
	}
	for (const name of [
		"imagesPath",
		"urlPath",
		"base64Path"
	]) {
		const path = optionalString(value[name], name, 1024);
		if (path) {
			dataPathSegments(path);
			response[name] = path;
		}
	}
	return response;
}
/**
* `null` and `{}` mean "clear this optional block", so a model can be switched back to
* standard field mapping. The Web editor sends `null` whenever its template or polling
* textarea is emptied; treating that as a value used to store `bodyTemplate: null`, which
* then made every generation fail with "Rendered HTTP body must be an object", and kept
* stale polling config alive because `?? existing` swallowed the null.
*/
function clearsOptionalBlock(input) {
	return input === null || isRecord$1(input) && Object.keys(input).length === 0;
}
function jsonValue(input) {
	if (input === null || typeof input === "string" || typeof input === "boolean") return input;
	if (typeof input === "number") {
		invariant(Number.isFinite(input), "INVALID_INPUT", "Template numbers must be finite.");
		return input;
	}
	if (Array.isArray(input)) return input.map(jsonValue);
	if (isRecord$1(input)) return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, jsonValue(value)]));
	throw new StudioError("INVALID_INPUT", "bodyTemplate must contain only lossless JSON values.");
}
function normalizeModel(input, providers, existing, options = {}) {
	const value = objectInput(input, "Model");
	const modelId = existing?.id ?? id(value.id, "Model id");
	if (value.id !== void 0) invariant(value.id === modelId, "INVALID_INPUT", "Model id cannot be changed.");
	const providerId = id(value.providerId ?? existing?.providerId, "Model providerId");
	const provider = providers.find((item) => item.id === providerId);
	invariant(provider, "PROVIDER_NOT_FOUND", "The selected provider does not exist.", 404);
	const fieldsInput = value.fields ?? existing?.fields ?? [];
	invariant(Array.isArray(fieldsInput), "INVALID_INPUT", "Model fields must be an array.");
	const fields = fieldsInput.map(parameterField);
	invariant(new Set(fields.map((field) => field.key)).size === fields.length, "INVALID_INPUT", "Model parameter keys must be unique.");
	const method = value.method ?? existing?.method ?? "POST";
	invariant(method === "POST" || method === "PUT" || method === "GET", "INVALID_INPUT", "Model method must be POST, PUT, or GET.");
	const model = {
		id: modelId,
		providerId,
		name: requiredString(value.name ?? existing?.name, "Model name", 256),
		remoteName: requiredString(value.remoteName ?? existing?.remoteName, "Model remoteName", 512),
		enabled: value.enabled === void 0 ? existing?.enabled ?? true : boolean(value.enabled, "Model enabled"),
		method,
		fields,
		reference: referenceConfig(value.reference ?? existing?.reference)
	};
	const description = optionalString(value.description ?? existing?.description, "Model description", 4096);
	if (description) model.description = description;
	model.endpoint = optionalString(value.endpoint ?? existing?.endpoint, "Model endpoint", 4096) || (provider.protocol === "openai-images" ? "/images/generations" : "");
	const promptField = optionalString(value.promptField ?? existing?.promptField, "promptField", 512) ?? "prompt";
	const modelField = optionalString(value.modelField ?? existing?.modelField, "modelField", 512) ?? "model";
	dataPathSegments(promptField);
	dataPathSegments(modelField);
	model.promptField = promptField;
	model.modelField = modelField;
	const template = Object.hasOwn(value, "bodyTemplate") ? value.bodyTemplate : existing?.bodyTemplate;
	if (template !== void 0 && !clearsOptionalBlock(template)) model.bodyTemplate = jsonValue(template);
	const responseInput = Object.hasOwn(value, "response") ? value.response : existing?.response;
	if (responseInput !== void 0 && !clearsOptionalBlock(responseInput)) {
		const response = responseConfig(responseInput);
		if (response) model.response = response;
	}
	const pollingInput = Object.hasOwn(value, "polling") ? value.polling : existing?.polling;
	if (pollingInput !== void 0 && !clearsOptionalBlock(pollingInput)) {
		const polling = objectInput(pollingInput, "polling");
		const successValues = polling.successValues;
		const failureValues = polling.failureValues;
		invariant(Array.isArray(successValues) && successValues.length > 0 && successValues.every((item) => typeof item === "string"), "INVALID_INPUT", "polling.successValues must be a non-empty string array.");
		invariant(Array.isArray(failureValues) && failureValues.length > 0 && failureValues.every((item) => typeof item === "string"), "INVALID_INPUT", "polling.failureValues must be a non-empty string array.");
		const pollUrl = requiredString(polling.pollUrl, "polling.pollUrl", 4096);
		if (options.validatePollingOrigin !== false && /^https?:\/\//i.test(pollUrl)) {
			let target;
			try {
				target = new URL(pollUrl);
			} catch {
				throw new StudioError("INVALID_INPUT", "polling.pollUrl is not a valid URL.");
			}
			invariant(target.origin === new URL(provider.baseUrl).origin, "INVALID_INPUT", "polling.pollUrl must stay on the configured provider origin.", 400);
		}
		const jobIdPath = requiredString(polling.jobIdPath, "polling.jobIdPath", 1024);
		const statusPath = requiredString(polling.statusPath, "polling.statusPath", 1024);
		dataPathSegments(jobIdPath);
		dataPathSegments(statusPath);
		model.polling = {
			pollUrl,
			jobIdPath,
			statusPath,
			successValues,
			failureValues,
			intervalMs: polling.intervalMs === void 0 ? 1e3 : timeout(polling.intervalMs),
			maxWaitMs: polling.maxWaitMs === void 0 ? 12e4 : timeout(polling.maxWaitMs)
		};
	}
	return model;
}
function autonomy(input) {
	invariant(input === "smart" || input === "always" || input === "never", "INVALID_INPUT", "autonomy must be smart, always, or never.");
	return input;
}
function applyApiFields(model, params) {
	const body = {};
	for (const field of model.fields) {
		if (params[field.key] === void 0) continue;
		try {
			setDataPath(body, field.apiName, params[field.key]);
		} catch (error) {
			throw new StudioError("INVALID_MODEL", `Could not map parameter ${field.key} to its configured API path.`, 500, { cause: error });
		}
	}
	return body;
}

//#endregion
//#region src/host/session.ts
function attachmentRef(input) {
	if (!isRecord$1(input)) return void 0;
	if (typeof input.attachmentId !== "string" || !input.attachmentId || ![
		"image/png",
		"image/jpeg",
		"image/webp",
		"image/gif"
	].includes(String(input.mediaType)) || !Number.isSafeInteger(input.bytes) || input.bytes <= 0 || !Number.isInteger(input.width) || input.width <= 0 || !Number.isInteger(input.height) || input.height <= 0) return void 0;
	return {
		attachmentId: input.attachmentId,
		mediaType: input.mediaType,
		bytes: input.bytes,
		width: input.width,
		height: input.height,
		...typeof input.name === "string" ? { name: input.name } : {}
	};
}
/** Message lookup accepts any surface role; latest separately requires a genuine user-authored message. */
async function deriveSessionImages(session) {
	invariant(typeof session.deriveMessages === "function", "SESSION_UNAVAILABLE", "The current session cannot derive messages.", 409);
	const messages = await session.deriveMessages();
	invariant(Array.isArray(messages), "SESSION_UNAVAILABLE", "Session message history is invalid.", 409);
	const entries = [];
	for (const message of messages) {
		if (!isRecord$1(message) || typeof message.id !== "string" || !message.id || !Array.isArray(message.content)) continue;
		const userAuthored = message.role === "user" && isRecord$1(message.source) && message.source.kind === "user";
		for (const block of message.content) {
			if (!isRecord$1(block) || block.type !== "image") continue;
			const attachment = attachmentRef(block.attachment);
			if (!attachment) continue;
			entries.push({
				attachment,
				userAuthored,
				info: {
					messageId: message.id,
					attachmentId: attachment.attachmentId,
					mediaType: attachment.mediaType,
					width: attachment.width,
					height: attachment.height,
					bytes: attachment.bytes,
					...attachment.name ? { name: attachment.name } : {},
					latest: false
				}
			});
		}
	}
	const latestMessageId = entries.filter((entry) => entry.userAuthored).at(-1)?.info.messageId;
	for (const entry of entries) entry.info.latest = entry.userAuthored && entry.info.messageId === latestMessageId;
	return entries;
}
async function readSessionImages(session, attachments, reference, signal, limits) {
	const entries = await deriveSessionImages(session);
	const selected = reference.type === "latest" ? entries.filter((entry) => entry.info.latest) : entries.filter((entry) => entry.info.messageId === reference.messageId && (!reference.attachmentId || entry.info.attachmentId === reference.attachmentId));
	invariant(selected.length > 0, "SESSION_IMAGE_NOT_FOUND", reference.type === "latest" ? "No user-message image is available in this session." : "No image exactly matches the requested messageId and attachmentId.", 404);
	if (limits) {
		invariant(selected.length <= limits.maxImages, "TOO_MANY_REFERENCES", `Selected message expands to ${selected.length} images; at most ${limits.maxImages} are allowed.`, 413);
		for (const entry of selected) invariant(entry.attachment.bytes <= limits.maxImageBytes, "IMAGE_TOO_LARGE", `A session reference exceeds the ${limits.maxImageBytes}-byte limit.`, 413);
		invariant(selected.reduce((sum, entry) => sum + entry.attachment.bytes, 0) <= limits.maxBytes, "REFERENCES_TOO_LARGE", "Reference images exceed the aggregate byte limit.", 413);
	}
	const result = [];
	let totalBytes = 0;
	for (const entry of selected) {
		signal?.throwIfAborted();
		invariant(!limits || totalBytes + entry.attachment.bytes <= limits.maxBytes, "REFERENCES_TOO_LARGE", "Reference images exceed the aggregate byte limit.", 413);
		const stored = await attachments.readImage(entry.attachment, signal);
		invariant(stored.data.byteLength === entry.attachment.bytes, "SESSION_IMAGE_CHANGED", "A session attachment changed while it was being read.", 409);
		totalBytes += stored.data.byteLength;
		result.push({
			entry,
			data: stored.data
		});
	}
	return result;
}

//#endregion
//#region src/host/template.ts
const tokenPattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
function variable(token, variables) {
	if (token === "model" || token === "prompt" || token === "reference" || token === "references" || token === "jobId") return variables[token];
	if (token.startsWith("param:")) return variables.params[token.slice(6)];
	throw new StudioError("INVALID_TEMPLATE", `Unknown template variable: ${token}.`, 500);
}
function textValue(value) {
	if (value === void 0 || value === null) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return JSON.stringify(value);
}
function renderTemplateString(input, variables) {
	const trimmed = input.trim();
	const exact = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(trimmed);
	if (exact) return variable(exact[1], variables);
	return input.replace(tokenPattern, (_match, token) => textValue(variable(token.trim(), variables)));
}
/** Undefined full-value variables remove their containing object property. */
function renderTemplate(input, variables) {
	if (typeof input === "string") return renderTemplateString(input, variables);
	if (input === null || typeof input === "number" || typeof input === "boolean") return input;
	if (Array.isArray(input)) return input.map((item) => {
		const rendered = renderTemplate(item, variables);
		return rendered === void 0 ? null : rendered;
	});
	if (isRecord$1(input)) {
		const result = {};
		for (const [key, value] of Object.entries(input)) {
			const rendered = renderTemplate(value, variables);
			if (rendered !== void 0) result[key] = rendered;
		}
		return result;
	}
	throw new StudioError("INVALID_TEMPLATE", "HTTP template contains a non-JSON value.", 500);
}
function flattenQuery(value, prefix = "", target = new URLSearchParams()) {
	for (const [key, item] of Object.entries(value)) {
		if (item === void 0) continue;
		const path = prefix ? `${prefix}.${key}` : key;
		if (Array.isArray(item)) {
			for (const entry of item) if (entry !== void 0) target.append(path, isRecord$1(entry) || Array.isArray(entry) ? JSON.stringify(entry) : String(entry));
		} else if (isRecord$1(item)) flattenQuery(item, path, target);
		else target.append(path, String(item));
	}
	return target;
}
/** Extract Markdown image targets first, then conservatively accept plain HTTP(S) URLs. */
function extractMarkdownImageUrls(markdown) {
	const urls = [];
	const add = (value) => {
		if (!value) return;
		const cleaned = value.trim().replace(/^<|>$/g, "").replace(/[)\],.;!?]+$/g, "");
		if (/^https?:\/\//i.test(cleaned) || /^data:image\//i.test(cleaned)) urls.push(cleaned);
	};
	for (const match of markdown.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g)) add(match[1] ?? match[2]);
	if (urls.length === 0) for (const match of markdown.matchAll(/https?:\/\/[^\s<>"'`]+/g)) add(match[0]);
	return [...new Set(urls)].slice(0, 16);
}
function asResponseText(value) {
	if (typeof value === "string") return value;
	invariant(value !== void 0, "INVALID_PROVIDER_RESPONSE", "Configured Markdown response path did not contain text.", 422);
	return JSON.stringify(value);
}

//#endregion
//#region src/host/generator.ts
const DEFAULT_TIMEOUT_MS = 12e4;
const MAX_PROVIDER_REDIRECTS = 5;
const MAX_REFERENCES = 20;
const DEFAULT_MULTI_REFERENCES = 16;
function shortString(value, label, max = 512) {
	invariant(typeof value === "string" && value.trim().length > 0 && value.length <= max, "INVALID_INPUT", `${label} is invalid.`);
	return value.trim();
}
function normalizeReference(input) {
	const value = objectInput(input, "Reference");
	const role = value.role === void 0 ? void 0 : shortString(value.role, "Reference role", 256);
	switch (value.type) {
		case "latest": return {
			type: "latest",
			...role ? { role } : {}
		};
		case "message": return {
			type: "message",
			messageId: shortString(value.messageId, "messageId"),
			...value.attachmentId !== void 0 ? { attachmentId: shortString(value.attachmentId, "attachmentId") } : {},
			...role ? { role } : {}
		};
		case "gallery": return {
			type: "gallery",
			id: shortString(value.id, "Gallery id"),
			...role ? { role } : {}
		};
		case "upload": {
			const name = shortString(value.name, "Upload name", 255);
			invariant(!/[/\\\u0000]/.test(name), "INVALID_INPUT", "Upload name must be a display filename, not a path.");
			return {
				type: "upload",
				name,
				mediaType: shortString(value.mediaType, "Upload mediaType", 128).toLowerCase(),
				data: shortString(value.data, "Upload data", Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4096),
				...role ? { role } : {}
			};
		}
		default: throw new StudioError("INVALID_REFERENCE", "Reference type must be latest, message, gallery, or upload.");
	}
}
function normalizeGenerateRequest(input, forcedSource) {
	const value = objectInput(input, "Generate request");
	const source = forcedSource ?? value.source;
	invariant(source === "chat" || source === "studio", "INVALID_INPUT", "Generation source must be chat or studio.");
	const prompt = value.prompt;
	invariant(typeof prompt === "string" && prompt.trim().length > 0 && prompt.length <= 32768, "INVALID_INPUT", "prompt must be a non-empty string of at most 32768 characters.");
	const references = value.references === void 0 ? [] : value.references;
	invariant(Array.isArray(references) && references.length <= MAX_REFERENCES, "INVALID_REFERENCE", `At most ${MAX_REFERENCES} references are allowed.`);
	const normalizedReferences = references.map(normalizeReference);
	for (const reference of normalizedReferences) if (source === "chat") invariant(reference.type !== "upload", "UPLOAD_NOT_ALLOWED_FOR_AI", "AI generation cannot upload arbitrary data; use session or gallery references.", 403);
	else invariant(reference.type === "gallery" || reference.type === "upload", "INVALID_REFERENCE", "Manual HTTP generation accepts only gallery or upload references.");
	if (value.params !== void 0) objectInput(value.params, "params");
	return {
		...value.modelId !== void 0 ? { modelId: shortString(value.modelId, "modelId", 128) } : {},
		prompt,
		...value.params !== void 0 ? { params: value.params } : {},
		references: normalizedReferences,
		source,
		...value.sessionId !== void 0 ? { sessionId: shortString(value.sessionId, "sessionId", 512) } : {},
		...value.confirmationToken !== void 0 ? { confirmationToken: shortString(value.confirmationToken, "confirmationToken", 256) } : {}
	};
}
function providerSecrets(provider) {
	return [provider.apiKey ?? "", ...Object.values(provider.headers ?? {})].filter((value) => value.length > 0);
}
function endpointUrl(provider, endpoint) {
	if (endpoint && /^https?:\/\//i.test(endpoint)) {
		const absolute = new URL(endpoint);
		invariant(!absolute.username && !absolute.password, "INVALID_MODEL", "Provider endpoints cannot contain credentials.", 500);
		return absolute;
	}
	const base = new URL(provider.baseUrl);
	const suffix = new URL(endpoint || "/", "http://image-studio.invalid");
	base.pathname = `${base.pathname.replace(/\/+$/, "")}/${suffix.pathname.replace(/^\/+/, "")}`.replace(/\/{2,}/g, "/");
	if (suffix.search) base.search = suffix.search;
	return base;
}
function applyAuthentication(provider, url, headers) {
	for (const [name, value] of Object.entries(provider.headers ?? {})) headers[name] = value;
	if (!provider.apiKey) return;
	if (provider.authIn === "query") url.searchParams.set(provider.authQueryName || "key", provider.apiKey);
	else {
		const scheme = provider.authScheme ?? "Bearer";
		headers[provider.authHeader || "Authorization"] = scheme ? `${scheme} ${provider.apiKey}` : provider.apiKey;
	}
}
function diagnostic(bytes, provider) {
	const text = Buffer.from(bytes).toString("utf8");
	let detail = "";
	try {
		const value = JSON.parse(text);
		if (isRecord$1(value)) {
			const error = isRecord$1(value.error) ? value.error : value;
			if (typeof error.message === "string") detail = error.message;
		}
	} catch {
		if (text.length <= 64e3) detail = text;
	}
	return sanitizeDiagnostic(detail, providerSecrets(provider));
}
async function readLimited(response, maximum) {
	const rawDeclared = response.headers.get("content-length");
	const declared = rawDeclared === null || rawDeclared.trim() === "" ? NaN : Number(rawDeclared);
	if (Number.isFinite(declared) && declared > maximum) {
		const body = response.body;
		if (body) try {
			Promise.resolve(body.cancel()).catch(() => void 0);
		} catch {}
		throw new StudioError("RESPONSE_TOO_LARGE", `Provider response exceeds the ${maximum}-byte limit.`, 413);
	}
	if (!response.body) return new Uint8Array();
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maximum) {
				await reader.cancel().catch(() => void 0);
				throw new StudioError("RESPONSE_TOO_LARGE", `Provider response exceeds the ${maximum}-byte limit.`, 413);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}
function redirectedRequest(init, from, to, status) {
	const sameOrigin = from.origin === to.origin;
	const headers = new Headers(init.headers);
	if (!sameOrigin) {
		for (const name of [...headers.keys()]) if (name.toLowerCase() !== "accept" && name.toLowerCase() !== "content-type") headers.delete(name);
	}
	const method = (init.method ?? "GET").toUpperCase();
	const rewriteToGet = status === 303 && method !== "GET" && method !== "HEAD" || (status === 301 || status === 302) && method === "POST";
	const next = {
		...init,
		headers
	};
	if (rewriteToGet) {
		next.method = "GET";
		delete next.body;
		headers.delete("content-type");
	}
	return next;
}
async function fetchBytes(fetchImpl, url, init, provider, signal, maximum) {
	const controller = new AbortController();
	let timedOut = false;
	const timeoutMs = provider.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const onAbort = () => controller.abort(signal?.reason);
	if (signal) if (signal.aborted) onAbort();
	else signal.addEventListener("abort", onAbort, { once: true });
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new DOMException("Provider request timed out.", "TimeoutError"));
	}, timeoutMs);
	try {
		let currentUrl = url;
		let currentInit = {
			...init,
			redirect: "manual"
		};
		for (let hop = 0;; hop += 1) {
			controller.signal.throwIfAborted();
			const response = await fetchImpl(currentUrl, {
				...currentInit,
				signal: controller.signal,
				redirect: "manual"
			});
			if ([
				301,
				302,
				303,
				307,
				308
			].includes(response.status)) {
				const location = response.headers.get("location");
				await response.body?.cancel().catch(() => void 0);
				if (location === null) throw new StudioError("PROVIDER_HTTP_ERROR", `Provider request failed with HTTP ${response.status}.`, 502);
				if (hop >= MAX_PROVIDER_REDIRECTS) throw new StudioError("PROVIDER_REDIRECT_LIMIT", `Provider request exceeded ${MAX_PROVIDER_REDIRECTS} redirects.`, 502);
				let next;
				try {
					next = new URL(location, currentUrl);
				} catch {
					throw new StudioError("INVALID_PROVIDER_RESPONSE", "Provider redirected to an invalid URL.", 422);
				}
				if (next.protocol !== "http:" && next.protocol !== "https:") throw new StudioError("INVALID_PROVIDER_RESPONSE", "Provider redirect must use HTTP or HTTPS.", 422);
				if (next.username || next.password) throw new StudioError("INVALID_PROVIDER_RESPONSE", "Provider redirect cannot embed credentials.", 422);
				invariant(next.origin === currentUrl.origin, "CROSS_ORIGIN_REDIRECT", "Provider redirected to a different origin; the request was refused to protect credentials and request data.", 422);
				currentInit = redirectedRequest(currentInit, currentUrl, next, response.status);
				currentUrl = next;
				continue;
			}
			if (!response.ok) {
				const detail = diagnostic(await readLimited(response, 64 * 1024).catch(() => new Uint8Array()), provider);
				throw new StudioError("PROVIDER_HTTP_ERROR", `Provider request failed with HTTP ${response.status}.${detail ? ` ${detail}` : ""}`, 502);
			}
			return {
				bytes: await readLimited(response, maximum),
				contentType: response.headers.get("content-type") ?? ""
			};
		}
	} catch (error) {
		if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was cancelled.", "AbortError");
		if (timedOut) throw new StudioError("UPSTREAM_TIMEOUT", `Provider request exceeded ${timeoutMs} ms.`, 408, { cause: error });
		if (error instanceof StudioError) throw error;
		throw new StudioError("UPSTREAM_REQUEST_FAILED", "Could not reach the image provider. No credentials or response details were exposed.", 502, { cause: error });
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}
function parseJson(bytes) {
	try {
		return JSON.parse(Buffer.from(bytes).toString("utf8"));
	} catch (error) {
		throw new StudioError("INVALID_PROVIDER_RESPONSE", "Provider returned malformed JSON.", 422, { cause: error });
	}
}
function sleep(milliseconds, signal) {
	if (milliseconds <= 0) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(done, milliseconds);
		const onAbort = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			reject(signal?.reason ?? new DOMException("The operation was cancelled.", "AbortError"));
		};
		function done() {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}
		if (signal) if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	});
}
function pathFrom(item, root, configured, fallbacks) {
	if (configured) {
		if (configured.startsWith("$.")) return getDataPath(root, configured);
		const local = getDataPath(item, configured);
		return local === void 0 ? getDataPath(root, configured) : local;
	}
	for (const path of fallbacks) {
		const value = getDataPath(item, path);
		if (value !== void 0) return value;
	}
}
function responseCandidates(payload, model) {
	const response = model.response ?? {};
	if (response.type === "markdown") return extractMarkdownImageUrls(asResponseText(response.imagesPath ? getDataPath(payload, response.imagesPath) : response.urlPath ? getDataPath(payload, response.urlPath) : payload));
	let items;
	if (response.imagesPath) items = getDataPath(payload, response.imagesPath);
	else if (!response.urlPath && !response.base64Path) items = getDataPath(payload, "data");
	if (items === void 0 && (response.urlPath || response.base64Path)) items = payload;
	invariant(items !== void 0 && items !== null, "INVALID_PROVIDER_RESPONSE", "Provider response did not contain the configured image collection.", 422);
	const list = Array.isArray(items) ? items : [items];
	invariant(list.length > 0 && list.length <= MAX_IMAGES_PER_RESPONSE, "INVALID_PROVIDER_RESPONSE", `Provider must return between 1 and ${MAX_IMAGES_PER_RESPONSE} images.`, 422);
	return list.map((item) => {
		if (typeof item === "string") return item;
		invariant(isRecord$1(item), "INVALID_PROVIDER_RESPONSE", "Provider image entry must be a string or object.", 422);
		const url = pathFrom(item, payload, response.urlPath, [
			"url",
			"image_url",
			"imageUrl"
		]);
		if (typeof url === "string") return url;
		const base64 = pathFrom(item, payload, response.base64Path, [
			"b64_json",
			"base64",
			"image"
		]);
		if (typeof base64 === "string") return base64;
		throw new StudioError("INVALID_PROVIDER_RESPONSE", "Provider image entry had neither a URL nor Base64 data.", 422);
	});
}
function encodedReferences(model, references) {
	const mode = model.reference.mode;
	const all = references.map((reference) => {
		const base64 = Buffer.from(reference.data).toString("base64");
		const dataUrl = `data:${reference.mediaType};base64,${base64}`;
		if (mode === "data-url") return dataUrl;
		if (mode === "base64") return base64;
		if (mode === "image-url-objects") return { image_url: dataUrl };
		return dataUrl;
	});
	return {
		first: all[0],
		all
	};
}
function formBody(fields, model, references) {
	const form = new FormData();
	const query = flattenQuery(fields);
	for (const [name, value] of query) form.append(name, value);
	const field = model.reference.field || (model.reference.multiple ? "image[]" : "image");
	for (const reference of references) {
		const copy = new Uint8Array(reference.data);
		form.append(field, new Blob([copy], { type: reference.mediaType }), reference.name);
	}
	return form;
}
function safeJobId(value) {
	if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : void 0;
	if (typeof value !== "string" || value.length === 0 || value.length > 512) return void 0;
	return /^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(value) && !value.includes("..") ? value : void 0;
}
function renderPollingUrl(provider, template, variables) {
	const rendered = renderTemplateString(template, variables);
	invariant(typeof rendered === "string" && rendered.length > 0, "INVALID_MODEL", "polling.pollUrl did not render to a URL.", 500);
	const url = endpointUrl(provider, rendered);
	const base = new URL(provider.baseUrl);
	invariant(url.origin === base.origin, "INVALID_MODEL", "Asynchronous polling URL must stay on the configured provider origin.", 422);
	invariant(!url.username && !url.password, "INVALID_MODEL", "Polling URL cannot contain credentials.", 500);
	return url;
}
function statusIs(value, accepted) {
	return accepted.some((item) => item.toLocaleLowerCase() === String(value ?? "").toLocaleLowerCase());
}
var ImageGenerator = class {
	store;
	attachments;
	maxImageBytes;
	fetchImpl;
	/** Present only when a test injects fetch; then image downloads keep using that double. */
	injectedFetch;
	lookupImpl;
	confirmations;
	constructor(store, attachments, options = {}) {
		this.store = store;
		this.attachments = attachments;
		this.maxImageBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES;
		this.injectedFetch = options.fetchImpl;
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
		this.lookupImpl = options.lookupImpl;
		this.confirmations = options.confirmations;
		invariant(typeof this.fetchImpl === "function", "FETCH_UNAVAILABLE", "This Node runtime does not provide fetch.", 500);
	}
	async generate(input, options = {}) {
		const request = normalizeGenerateRequest(input, input.source);
		const { settings, revision } = this.store.getSettingsSnapshot();
		const modelId = request.modelId ?? settings.defaultModelId;
		invariant(modelId, "MODEL_NOT_CONFIGURED", "Select a model or configure a default model first.", 409);
		const model = settings.models.find((item) => item.id === modelId);
		invariant(model && model.enabled, "MODEL_NOT_FOUND", "The selected enabled model was not found.", 404);
		const provider = settings.providers.find((item) => item.id === model.providerId);
		invariant(provider && provider.enabled, "PROVIDER_NOT_FOUND", "The selected enabled provider was not found.", 404);
		if (request.source === "chat") invariant(this.attachments, "ATTACHMENTS_UNAVAILABLE", "DSH attachment storage is unavailable.", 503);
		const params = validateParams(model, request.params);
		const referenceLimit = model.reference.maxImages ?? (model.reference.multiple === true ? DEFAULT_MULTI_REFERENCES : 1);
		invariant((request.references ?? []).length <= referenceLimit, "TOO_MANY_REFERENCES", `At most ${referenceLimit} logical reference(s) are allowed before expanding message images.`);
		const references = await this.resolveReferences(request.references ?? [], request.source, options.session, options.signal, referenceLimit);
		if (references.length && model.reference.mode === "none") throw new StudioError("REFERENCES_UNSUPPORTED", "This model does not accept reference images.");
		if (references.length && model.reference.mode === "multipart" && model.method === "GET") throw new StudioError("INVALID_MODEL", "Multipart references cannot be used with GET.", 500);
		this.assertSettingsRevision(revision);
		if (model.polling) renderPollingUrl(provider, model.polling.pollUrl, {
			model: model.remoteName,
			prompt: request.prompt,
			params,
			jobId: "preflight"
		});
		if (settings.autonomy === "always" && this.confirmations && request.source === "chat") {
			const fingerprint = requestFingerprint(request, {
				modelId: model.id,
				providerId: provider.id,
				params,
				configVersion: revision,
				resolvedReferences: references
			});
			const sessionId = request.sessionId ?? options.session?.id;
			if (request.confirmationToken === void 0) {
				const { token, expiresAt } = this.confirmations.issue({
					fingerprint,
					...sessionId !== void 0 ? { sessionId } : {}
				});
				throw new StudioError("CONFIRMATION_REQUIRED", `The "always" confirmation policy is active: no image was generated and no provider was called. Show the user the exact prompt, model, parameters and references, and ask for explicit approval. Resolved references: ${references.length ? references.map((reference) => `${reference.label} (sha256:${createHash("sha256").update(reference.data).digest("hex").slice(0, 12)})`).join("; ") : "none"}. Only after they clearly agree, call again with the identical arguments plus confirmationToken "${token}". The token is single-use and expires at ${new Date(expiresAt).toISOString()}.`, 409);
			}
			this.confirmations.consume({
				token: request.confirmationToken,
				fingerprint,
				...sessionId !== void 0 ? { sessionId } : {}
			});
		}
		const candidates = await this.requestImages(provider, model, request.prompt, params, references, options.signal);
		invariant(candidates.length > 0 && candidates.length <= MAX_IMAGES_PER_RESPONSE, "INVALID_PROVIDER_RESPONSE", "Provider returned no usable images.", 422);
		const prepared = [];
		for (const candidate of candidates) {
			options.signal?.throwIfAborted();
			const data = await this.materialize(candidate, provider, options.signal);
			const info = detectImage(data, this.maxImageBytes);
			prepared.push({
				data,
				mediaType: info.mediaType
			});
		}
		const negativeField = model.fields.find((field) => field.key === "negativePrompt" || field.apiName === "negative_prompt");
		const negativeValue = negativeField ? params[negativeField.key] : void 0;
		const result = {
			images: [],
			modelId: model.id,
			modelName: model.name,
			providerName: provider.name
		};
		const common = {
			prompt: request.prompt,
			...typeof negativeValue === "string" ? { negativePrompt: negativeValue } : {},
			provider,
			model,
			params,
			source: request.source,
			sessionId: request.sessionId ?? options.session?.id,
			references: references.map((reference) => ({
				type: reference.label.split(":", 1)[0] || "reference",
				label: reference.label,
				...reference.role ? { role: reference.role } : {}
			}))
		};
		const records = await this.store.saveImages(prepared.map((item) => ({
			...item,
			...common
		})));
		for (const [index, { data, mediaType }] of prepared.entries()) {
			const record = records[index];
			let attachment;
			if (request.source === "chat") try {
				attachment = await this.attachments.saveImage({
					data,
					mediaType,
					name: record.fileName
				});
			} catch (error) {
				throw new StudioError("ATTACHMENT_SAVE_FAILED", "The image(s) were generated and saved to the gallery, but saving the chat attachment failed. Check the gallery before retrying.", 502, { cause: error });
			}
			result.images.push({
				record,
				...attachment ? { attachment } : {}
			});
		}
		return result;
	}
	assertSettingsRevision(expected) {
		invariant(this.store.getSettingsRevision() === expected, "CONFIGURATION_CHANGED", "Image Studio settings changed while this request was being prepared. No provider was called; confirm the updated configuration again.", 409);
	}
	async resolveReferences(references, source, session, signal, limit) {
		const resolved = [];
		let totalBytes = 0;
		for (const reference of references) {
			signal?.throwIfAborted();
			if (reference.type === "gallery") {
				const record = this.store.getGalleryImage(reference.id);
				const declaredBytes = record.bytes ?? 0;
				invariant(declaredBytes > 0 && declaredBytes <= this.maxImageBytes, "IMAGE_TOO_LARGE", "The gallery reference exceeds the per-image byte limit.", 413);
				totalBytes += declaredBytes;
				invariant(totalBytes <= MAX_RESPONSE_BYTES, "REFERENCES_TOO_LARGE", "Reference images exceed the aggregate byte limit.", 413);
				const { record: current, data } = await this.store.readGalleryReference(reference.id);
				invariant(current.fileName === record.fileName && data.byteLength === declaredBytes, "GALLERY_REFERENCE_CHANGED", "The gallery reference changed while it was being read.", 409);
				resolved.push({
					data,
					mediaType: current.mediaType,
					name: current.fileName,
					label: `gallery:${reference.id}`,
					...reference.role ? { role: reference.role } : {}
				});
			} else if (reference.type === "upload") {
				invariant(source === "studio", "UPLOAD_NOT_ALLOWED_FOR_AI", "Upload references are restricted to manual HTTP generation.", 403);
				const decoded = reference.data.startsWith("data:") ? decodeDataUrl(reference.data, this.maxImageBytes) : {
					data: decodeBase64(reference.data, this.maxImageBytes),
					declaredType: void 0
				};
				const info = detectImage(decoded.data, this.maxImageBytes);
				invariant(reference.mediaType === info.mediaType && (!decoded.declaredType || decoded.declaredType === info.mediaType), "IMAGE_TYPE_MISMATCH", "Uploaded mediaType does not match the actual image signature.", 422);
				totalBytes += decoded.data.byteLength;
				invariant(totalBytes <= MAX_RESPONSE_BYTES, "REFERENCES_TOO_LARGE", "Reference images exceed the aggregate byte limit.", 413);
				resolved.push({
					data: decoded.data,
					mediaType: info.mediaType,
					name: reference.name,
					label: `upload:${reference.name}`,
					...reference.role ? { role: reference.role } : {}
				});
			} else {
				invariant(source === "chat" && session && this.attachments, "SESSION_UNAVAILABLE", "Session references require an active DSH agent session.", 409);
				const selected = await readSessionImages(session, this.attachments, reference, signal, {
					maxImages: limit,
					maxBytes: MAX_RESPONSE_BYTES,
					maxImageBytes: this.maxImageBytes
				});
				for (const { entry, data } of selected) {
					signal?.throwIfAborted();
					invariant(resolved.length < limit, "TOO_MANY_REFERENCES", `Expanded session references exceed this model's ${limit}-image limit.`, 413);
					const info = detectImage(data, this.maxImageBytes);
					totalBytes += data.byteLength;
					invariant(totalBytes <= MAX_RESPONSE_BYTES, "REFERENCES_TOO_LARGE", "Reference images exceed the aggregate byte limit.", 413);
					resolved.push({
						data,
						mediaType: info.mediaType,
						name: entry.attachment.name ?? `${entry.info.attachmentId}.png`,
						label: `${reference.type}:${entry.info.messageId}:${entry.info.attachmentId}`,
						...reference.role ? { role: reference.role } : {}
					});
				}
			}
		}
		return resolved;
	}
	async requestImages(provider, model, prompt, params, references, signal) {
		const multipart = references.length > 0 && model.reference.mode === "multipart";
		const editEndpoint = model.reference.editEndpoint || (multipart ? "/images/edits" : void 0);
		const url = endpointUrl(provider, references.length > 0 && editEndpoint ? editEndpoint : model.endpoint);
		const headers = {};
		let body;
		const encoded = encodedReferences(model, references);
		const variables = {
			model: model.remoteName,
			prompt,
			reference: encoded.first,
			references: encoded.all,
			params
		};
		if (provider.protocol === "http-template" && model.bodyTemplate !== void 0 && model.method !== "GET") {
			const rendered = renderTemplate(model.bodyTemplate, variables);
			invariant(isRecord$1(rendered), "INVALID_TEMPLATE", "Rendered HTTP body must be an object.", 500);
			body = rendered;
		} else {
			body = applyApiFields(model, params);
			try {
				setDataPath(body, model.modelField || "model", model.remoteName);
				setDataPath(body, model.promptField || "prompt", prompt);
			} catch (error) {
				throw new StudioError("INVALID_MODEL", "modelField or promptField conflicts with a dynamic parameter path.", 500, { cause: error });
			}
		}
		if (references.length && !multipart) {
			const field = model.reference.field || (model.reference.multiple ? "images" : "image");
			const value = model.reference.multiple ? encoded.all : encoded.first;
			try {
				setDataPath(body, field, value);
			} catch (error) {
				throw new StudioError("INVALID_MODEL", "reference.field conflicts with the request body.", 500, { cause: error });
			}
		}
		applyAuthentication(provider, url, headers);
		const method = model.method || "POST";
		const init = {
			method,
			headers
		};
		if (method === "GET") {
			const query = flattenQuery(body);
			for (const [key, value] of query) url.searchParams.append(key, value);
		} else if (multipart) {
			body = Object.fromEntries(Object.entries(body).filter(([key]) => key !== model.reference.field));
			init.body = formBody(body, model, references);
		} else {
			headers["content-type"] = "application/json";
			init.body = JSON.stringify(body);
		}
		const initial = await fetchBytes(this.fetchImpl, url, init, provider, signal, model.response?.type === "binary" && !model.polling ? this.maxImageBytes : MAX_RESPONSE_BYTES);
		if (model.response?.type === "binary") return [initial.bytes];
		const payload = parseJson(initial.bytes);
		if (!model.polling) return responseCandidates(payload, model);
		return this.pollImages(provider, model, payload, variables, signal);
	}
	async pollImages(provider, model, initialPayload, variables, signal) {
		const polling = model.polling;
		const maximum = polling.maxWaitMs ?? DEFAULT_TIMEOUT_MS;
		const deadline = Date.now() + maximum;
		let payload = initialPayload;
		let rememberedJobId;
		while (true) {
			signal?.throwIfAborted();
			const status = getDataPath(payload, polling.statusPath);
			if (statusIs(status, polling.successValues)) return responseCandidates(payload, model);
			if (statusIs(status, polling.failureValues)) throw new StudioError("PROVIDER_JOB_FAILED", `Provider reported asynchronous generation failure (${String(status)}).`, 422);
			const discovered = safeJobId(getDataPath(payload, polling.jobIdPath));
			if (discovered !== void 0) rememberedJobId = discovered;
			const jobId = rememberedJobId;
			invariant(jobId !== void 0, "INVALID_PROVIDER_RESPONSE", "Asynchronous response did not contain a safe job id (use an opaque scalar, not a URL or path).", 422);
			if (Date.now() >= deadline) throw new StudioError("POLL_TIMEOUT", `Asynchronous image generation exceeded ${maximum} ms.`, 408);
			await sleep(Math.min(polling.intervalMs ?? 1e3, Math.max(0, deadline - Date.now())), signal);
			const url = renderPollingUrl(provider, polling.pollUrl, {
				...variables,
				jobId
			});
			const headers = {};
			applyAuthentication(provider, url, headers);
			payload = parseJson((await fetchBytes(this.fetchImpl, url, {
				method: "GET",
				headers
			}, provider, signal, MAX_RESPONSE_BYTES)).bytes);
		}
	}
	async materialize(candidate, provider, signal) {
		if (candidate instanceof Uint8Array) return candidate;
		if (candidate.startsWith("data:")) return decodeDataUrl(candidate, this.maxImageBytes).data;
		if (/^https?:\/\//i.test(candidate)) {
			let url;
			try {
				url = new URL(candidate);
			} catch {
				throw new StudioError("INVALID_PROVIDER_RESPONSE", "Provider returned an invalid image URL.", 422);
			}
			invariant(!url.username && !url.password, "INVALID_PROVIDER_RESPONSE", "Image URL cannot embed credentials.", 422);
			const allowPrivate = provider.allowPrivateImageDownloads === true;
			for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
				const download = this.injectedFetch ? await this.fetchRawWithInjectedFetch(url, provider, allowPrivate, signal) : await this.fetchRawPinned(url, provider, signal);
				const location = download.location;
				if (download.status >= 300 && download.status < 400 && location) {
					if (hop === MAX_IMAGE_REDIRECTS) throw new StudioError("INVALID_PROVIDER_RESPONSE", "Image download redirected too many times.", 422);
					let next;
					try {
						next = new URL(location, url);
					} catch {
						throw new StudioError("INVALID_PROVIDER_RESPONSE", "Image download redirected to an invalid URL.", 422);
					}
					url = next;
					continue;
				}
				return download.bytes;
			}
			throw new StudioError("INVALID_PROVIDER_RESPONSE", "Image download redirected too many times.", 422);
		}
		return decodeBase64(candidate, this.maxImageBytes);
	}
	downloadHttpError(provider, status, bytes) {
		const detail = diagnostic(bytes, provider);
		return new StudioError("PROVIDER_HTTP_ERROR", `Image download failed with HTTP ${status}.${detail ? ` ${detail}` : ""}`, 502);
	}
	/**
	* Default image download: node:http(s) with a pinned DNS lookup.
	* `requestImageHop` re-validates and re-pins every redirect hop; this wrapper only turns a
	* non-redirect error status into the same public error the fetch downloader produced.
	*/
	async fetchRawPinned(url, provider, signal) {
		const hop = await requestImageHop(url, {
			allowPrivate: provider.allowPrivateImageDownloads === true,
			timeoutMs: provider.timeoutMs ?? DEFAULT_TIMEOUT_MS,
			maxBytes: this.maxImageBytes,
			...signal !== void 0 ? { signal } : {},
			...this.lookupImpl !== void 0 ? { lookupImpl: this.lookupImpl } : {}
		});
		if (hop.status >= 300 && hop.status < 400) return {
			status: hop.status,
			...hop.location !== void 0 ? { location: hop.location } : {},
			bytes: hop.bytes
		};
		if (hop.status < 200 || hop.status >= 300) throw this.downloadHttpError(provider, hop.status, hop.bytes);
		return {
			status: hop.status,
			bytes: hop.bytes
		};
	}
	/** Injected-fetch download: preserves the previous fetchImpl test-injection semantics. */
	async fetchRawWithInjectedFetch(url, provider, allowPrivate, signal) {
		await assertPublicDownloadTarget(url, allowPrivate);
		const fetchImpl = this.injectedFetch;
		const controller = new AbortController();
		let timedOut = false;
		const timeoutMs = provider.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const onAbort = () => controller.abort(signal?.reason);
		if (signal) if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort(new DOMException("Image download timed out.", "TimeoutError"));
		}, timeoutMs);
		try {
			const response = await fetchImpl(url, {
				method: "GET",
				headers: {},
				signal: controller.signal,
				redirect: "manual"
			});
			if (response.status >= 300 && response.status < 400) {
				await response.body?.cancel().catch(() => void 0);
				const location = response.headers.get("location");
				return {
					status: response.status,
					...location !== null ? { location } : {},
					bytes: new Uint8Array()
				};
			}
			if (!response.ok) {
				const body = await readLimited(response, 64 * 1024).catch(() => new Uint8Array());
				throw this.downloadHttpError(provider, response.status, body);
			}
			return {
				status: response.status,
				bytes: await readLimited(response, this.maxImageBytes)
			};
		} catch (error) {
			if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was cancelled.", "AbortError");
			if (timedOut) throw new StudioError("UPSTREAM_TIMEOUT", `Image download exceeded ${timeoutMs} ms.`, 408, { cause: error });
			throw error;
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		}
	}
};

//#endregion
//#region src/host/prompt-library.ts
/** Snapshot directory shipped with the plugin, next to `lib/` and `src/`. */
const PROMPT_LIBRARY_SNAPSHOT_DIRECTORY = "prompt-library";
/** Order baseline file: its `order` controls the category bar, like the source plugin. */
const PROMPT_LIBRARY_BASE_FILE = "tags.json";
/** Personal presets live outside the prompt entries, matching the source plugin. */
const PROMPT_LIBRARY_PRESETS_FILE = "presets.json";
const PROMPT_LIBRARY_DEFAULT_LIMIT = 60;
const PROMPT_LIBRARY_MAX_LIMIT = 100;
/** User preset limits. The same values are enforced in memory and by the HTTP route. */
const PROMPT_LIBRARY_MAX_PRESETS = 100;
const PROMPT_LIBRARY_PRESET_NAME_MAX = 80;
const PROMPT_LIBRARY_PRESET_TEXT_MAX = 32768;
/** Resolve the bundled snapshot directory from a module URL (built `lib/` or `src/host/`). */
function resolvePromptLibraryDirectory(moduleUrl = import.meta.url) {
	let directory = path.dirname(fileURLToPath(moduleUrl));
	for (let depth = 0; depth < 6; depth += 1) {
		const candidate = path.join(directory, PROMPT_LIBRARY_SNAPSHOT_DIRECTORY);
		if (existsSync(candidate)) return candidate;
		const parent = path.dirname(directory);
		if (parent === directory) break;
		directory = parent;
	}
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isPromptItem(value) {
	return isRecord(value);
}
function isAdultCategory(name) {
	return /NSFW/i.test(name);
}
function isNegativeCategory(name) {
	return name.includes("负面");
}
function stableId(prefix, key) {
	return `${prefix}_${createHash("sha1").update(key, "utf8").digest("hex").slice(0, 12)}`;
}
/** Trimmed preset name, validated against the public 1–80 character limit. */
function presetNameFromInput(value) {
	invariant(typeof value === "string", "INVALID_INPUT", "Preset name must be a string.");
	const name = value.trim();
	invariant(name.length >= 1 && name.length <= PROMPT_LIBRARY_PRESET_NAME_MAX, "INVALID_INPUT", `Preset name must be 1-${PROMPT_LIBRARY_PRESET_NAME_MAX} characters after trimming.`);
	return name;
}
/** Trimmed preset text, validated against the public 1–32768 character limit. */
function presetTextFromInput(value) {
	invariant(typeof value === "string", "INVALID_INPUT", "Preset text must be a string.");
	const text = value.trim();
	invariant(text.length >= 1 && text.length <= PROMPT_LIBRARY_PRESET_TEXT_MAX, "INVALID_INPUT", `Preset text must be 1-${PROMPT_LIBRARY_PRESET_TEXT_MAX} characters after trimming.`);
	return text;
}
/**
* Persist the complete preset mapping `{ name: text }` to a temporary file, then rename
* it over the target so a crash never leaves a half-written user file. Mode 0600 keeps
* the user's own prompt data private, matching the rest of the plugin's Host data.
*/
async function writePresetsAtomic(file, presets) {
	const directory = path.dirname(file);
	await mkdir(directory, { recursive: true });
	const mapping = {};
	for (const preset of presets) mapping[preset.name] = preset.text;
	const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, `${JSON.stringify(mapping, null, 2)}\n`, {
			encoding: "utf8",
			flag: "wx",
			mode: 384
		});
		await rename(temporary, file);
	} catch (error) {
		try {
			await unlink(temporary);
		} catch {}
		throw error;
	}
}
async function isRegularFile(file) {
	try {
		return (await stat(file)).isFile();
	} catch {
		return false;
	}
}
function errorText(error) {
	return error instanceof Error ? error.message : String(error);
}
function nonEmptyString(value) {
	if (typeof value !== "string" || value.trim() === "") return void 0;
	return value;
}
function normalizeItem(category, item) {
	const tag = nonEmptyString(item.t);
	if (tag === void 0) return void 0;
	const label = nonEmptyString(item.z) ?? tag;
	const alias = nonEmptyString(item.z2);
	const description = nonEmptyString(item.d);
	const lineCategory = nonEmptyString(item.cat);
	return {
		id: stableId("tag", `${category}\u0000${tag}`),
		category,
		tag,
		label,
		...alias === void 0 ? {} : { alias },
		...description === void 0 ? {} : { description },
		...lineCategory === void 0 ? {} : { lineCategory },
		adult: isAdultCategory(category),
		negative: isNegativeCategory(category)
	};
}
/** Every regular JSON file except backups/temp files, which start with `_` or `.`. */
function libraryFileName(name) {
	return name.toLowerCase().endsWith(".json") && !name.startsWith("_") && !name.startsWith(".");
}
function boundedInteger(value, fallback, minimum, maximum) {
	if (typeof value !== "number" || !Number.isSafeInteger(value)) return fallback;
	return Math.min(maximum, Math.max(minimum, value));
}
function searchTokens(query) {
	if (query === void 0) return [];
	return query.trim().toLowerCase().split(/\s+/).filter((token) => token !== "");
}
function matchesTokens(haystacks, tokens) {
	if (tokens.length === 0) return true;
	const lowered = haystacks.map((value) => value.toLowerCase());
	return tokens.every((token) => lowered.some((value) => value.includes(token)));
}
function entryHaystacks(entry) {
	return [
		entry.tag,
		entry.label,
		entry.alias ?? "",
		entry.description ?? "",
		entry.category,
		entry.lineCategory ?? ""
	];
}
/**
* Parsed prompt library. Parsing lives in {@link loadPromptLibrary}; this class filters,
* paginates, and persists the user's personal presets so it can also be constructed
* directly in tests.
*
* The snapshot includes NSFW categories and adult personal presets because the
* creation-page drawer shows the user's own local data; `adult` is metadata only.
*/
var PromptLibrary = class PromptLibrary {
	entries;
	categories;
	warnings;
	directory;
	/** User preset file; undefined means preset editing is unavailable (read-only library). */
	presetsFile;
	presetList;
	categoryLabels = /* @__PURE__ */ new Map();
	/** Every save/delete runs through this chain so writes never interleave or lose data. */
	writeQueue = Promise.resolve();
	constructor(snapshot) {
		this.entries = [...snapshot.entries];
		this.categories = [...snapshot.categories];
		this.presetList = [...snapshot.presets];
		this.warnings = [...snapshot.warnings];
		if (snapshot.directory !== void 0) this.directory = snapshot.directory;
		if (snapshot.presetsFile !== void 0) this.presetsFile = snapshot.presetsFile;
		for (const category of this.categories) {
			this.categoryLabels.set(category.id, category.label);
			this.categoryLabels.set(category.label, category.label);
		}
	}
	/** Current personal presets; snapshot presets until the user's file replaces them. */
	get presets() {
		return this.presetList;
	}
	/** Empty library for a Handler created without a snapshot; keeps the API shape valid. */
	static empty(warning) {
		return new PromptLibrary({
			entries: [],
			categories: [],
			presets: [],
			warnings: warning === void 0 ? [] : [warning]
		});
	}
	query(filter = {}) {
		const tokens = searchTokens(filter.query);
		const category = filter.category === void 0 || filter.category === "" ? void 0 : filter.category;
		let candidates = this.entries;
		if (category !== void 0) {
			const label = this.categoryLabels.get(category);
			candidates = label === void 0 ? [] : candidates.filter((entry) => entry.category === label);
		}
		if (tokens.length > 0) candidates = candidates.filter((entry) => matchesTokens(entryHaystacks(entry), tokens));
		const total = candidates.length;
		const offset = boundedInteger(filter.offset, 0, 0, Number.MAX_SAFE_INTEGER);
		const limit = boundedInteger(filter.limit, PROMPT_LIBRARY_DEFAULT_LIMIT, 1, PROMPT_LIBRARY_MAX_LIMIT);
		const presets = tokens.length === 0 ? this.presetList : this.presetList.filter((preset) => matchesTokens([preset.name, preset.text], tokens));
		return {
			entries: candidates.slice(offset, offset + limit),
			total,
			offset,
			limit,
			categories: [...this.categories],
			presets: [...presets],
			warnings: [...this.warnings]
		};
	}
	/**
	* Create or overwrite a personal preset (`{ name: text }`), keeping one entry per
	* trimmed name. The complete preset list is written atomically before memory is
	* updated, so a failed write leaves both the file and the query results untouched.
	*/
	async savePreset(name, text) {
		const presetName = presetNameFromInput(name);
		const presetText = presetTextFromInput(text);
		const file = this.requirePresetsFile();
		return this.serialized(async () => {
			const index = this.presetList.findIndex((preset) => preset.name === presetName);
			invariant(index >= 0 || this.presetList.length < PROMPT_LIBRARY_MAX_PRESETS, "PROMPT_PRESET_LIMIT_EXCEEDED", `At most ${PROMPT_LIBRARY_MAX_PRESETS} personal presets can be saved.`);
			const preset = {
				id: index >= 0 ? this.presetList[index].id : stableId("preset", presetName),
				name: presetName,
				text: presetText
			};
			const next = [...this.presetList];
			if (index < 0) next.push(preset);
			else next[index] = preset;
			await writePresetsAtomic(file, next);
			this.presetList.splice(0, this.presetList.length, ...next);
			return preset;
		});
	}
	/**
	* Delete one trimmed preset name. Returns false when the name does not exist so the
	* HTTP route can answer 404; a successful delete is persisted before memory changes.
	*/
	async deletePreset(name) {
		const presetName = presetNameFromInput(name);
		const file = this.requirePresetsFile();
		return this.serialized(async () => {
			const index = this.presetList.findIndex((preset) => preset.name === presetName);
			if (index < 0) return false;
			const next = this.presetList.filter((_preset, position) => position !== index);
			await writePresetsAtomic(file, next);
			this.presetList.splice(0, this.presetList.length, ...next);
			return true;
		});
	}
	requirePresetsFile() {
		invariant(this.presetsFile !== void 0, "PROMPT_PRESETS_UNAVAILABLE", "Prompt preset storage is not configured for this library instance. The library stays read-only.", 409);
		return this.presetsFile;
	}
	/** Serialize writes; a rejected operation must not poison the following one. */
	serialized(operation) {
		const result = this.writeQueue.then(operation, operation);
		this.writeQueue = result.then(() => void 0, () => void 0);
		return result;
	}
};
/** Merge source files using the same rules as the ComfyUI PromptLibrary loader. */
function mergePromptLibraryFiles(files) {
	const warnings = [];
	const merged = /* @__PURE__ */ new Map();
	const master = [];
	let order = [];
	let baselineFile;
	const insertCategory = (name) => {
		if (order.includes(name)) return;
		if (!master.includes(name)) {
			order.push(name);
			return;
		}
		const masterIndex = master.indexOf(name);
		let at = order.length;
		for (const later of master.slice(masterIndex + 1)) {
			const known = order.indexOf(later);
			if (known >= 0) {
				at = known;
				break;
			}
		}
		order.splice(at, 0, name);
	};
	for (const file of files) {
		const parsed = file.value;
		if (!isRecord(parsed)) {
			warnings.push(`Prompt library file "${file.name}" must contain a JSON object; it was skipped.`);
			continue;
		}
		if ("tags" in parsed && !isRecord(parsed.tags)) {
			warnings.push(`Prompt library file "${file.name}" has a non-object "tags" field; it was skipped.`);
			continue;
		}
		const categoryMap = isRecord(parsed.tags) ? parsed.tags : parsed;
		const fileOrder = Array.isArray(parsed.order) ? parsed.order.filter((value) => typeof value === "string") : [];
		if (baselineFile === void 0) {
			baselineFile = file.name;
			master.push(...fileOrder);
			for (const [name, items] of Object.entries(categoryMap)) if (Array.isArray(items)) merged.set(name, []);
			order = [...master.filter((name) => merged.has(name)), ...Object.keys(categoryMap).filter((name) => merged.has(name) && !master.includes(name))];
		}
		const categoryNames = [...fileOrder, ...Object.keys(categoryMap).filter((name) => !fileOrder.includes(name))];
		for (const categoryName of categoryNames) {
			const items = categoryMap[categoryName];
			if (!Array.isArray(items)) continue;
			if (!merged.has(categoryName)) {
				merged.set(categoryName, []);
				insertCategory(categoryName);
			}
			const list = merged.get(categoryName);
			const seen = /* @__PURE__ */ new Set();
			for (const item of list) {
				const tag = nonEmptyString(item.t);
				if (tag !== void 0) seen.add(tag);
			}
			for (const item of items) {
				if (!isPromptItem(item)) continue;
				const tag = nonEmptyString(item.t);
				if (tag === void 0 || seen.has(tag)) continue;
				list.push(item);
				seen.add(tag);
			}
		}
	}
	const populated = order.filter((name) => (merged.get(name)?.length ?? 0) > 0);
	const categoryNames = [...populated.filter((name) => !isNegativeCategory(name)), ...populated.filter((name) => isNegativeCategory(name))];
	const categories = [];
	const entries = [];
	for (const categoryName of categoryNames) {
		const categoryEntries = [];
		for (const item of merged.get(categoryName) ?? []) {
			const entry = normalizeItem(categoryName, item);
			if (entry !== void 0) categoryEntries.push(entry);
		}
		if (categoryEntries.length === 0) continue;
		categories.push({
			id: stableId("cat", categoryName),
			label: categoryName,
			count: categoryEntries.length,
			adult: isAdultCategory(categoryName),
			negative: isNegativeCategory(categoryName)
		});
		entries.push(...categoryEntries);
	}
	return {
		categories,
		entries,
		warnings
	};
}
async function parsePresetsFile(file, warnings) {
	const label = path.basename(file);
	let parsed;
	try {
		parsed = JSON.parse(await readFile(file, "utf8"));
	} catch (error) {
		const cause = error.code === "ENOENT" ? "is missing" : `could not be read: ${errorText(error)}`;
		warnings.push(`Prompt presets file "${label}" ${cause}.`);
		return [];
	}
	const mapping = isRecord(parsed) && isRecord(parsed.presets) ? parsed.presets : parsed;
	if (!isRecord(mapping)) {
		warnings.push(`Prompt presets file "${label}" must map preset names to text; it was skipped.`);
		return [];
	}
	const presets = [];
	for (const [name, text] of Object.entries(mapping)) {
		if (typeof text !== "string" || name.trim() === "") continue;
		const presetName = name.trim();
		presets.push({
			id: stableId("preset", presetName),
			name: presetName,
			text
		});
	}
	return presets;
}
/** Read the user's preset file only when it actually exists; absent means "use the baseline". */
async function loadUserPresets(presetsFile, warnings) {
	if (presetsFile === void 0 || !await isRegularFile(presetsFile)) return void 0;
	return parsePresetsFile(presetsFile, warnings);
}
/**
* Load the bundled snapshot. A missing/unreadable file becomes a warning instead
* of a startup failure so one malformed category or preset file cannot take the
* whole plugin down; the caller still always gets a usable library object.
*
* Personal presets come from `options.presetsFile` when it exists (the user's own
* editable copy); otherwise the snapshot `presets.json` acts as the initial baseline.
*/
async function loadPromptLibrary(options = {}) {
	const warnings = [];
	const presetsFile = options.presetsFile === void 0 ? void 0 : path.resolve(options.presetsFile);
	const userPresets = await loadUserPresets(presetsFile, warnings);
	const snapshotPresets = () => userPresets ?? [];
	let directory;
	if (options.directory !== void 0) directory = path.resolve(options.directory);
	else {
		directory = resolvePromptLibraryDirectory();
		if (directory === void 0) return new PromptLibrary({
			entries: [],
			categories: [],
			presets: snapshotPresets(),
			warnings: ["Bundled prompt library snapshot directory was not found next to the plugin package.", ...warnings],
			...presetsFile === void 0 ? {} : { presetsFile }
		});
	}
	let fileNames;
	try {
		fileNames = (await readdir(directory, { withFileTypes: true })).filter((dirent) => dirent.isFile() && libraryFileName(dirent.name)).map((dirent) => dirent.name).sort();
	} catch (error) {
		return new PromptLibrary({
			entries: [],
			categories: [],
			presets: snapshotPresets(),
			warnings: [`Prompt library snapshot directory "${directory}" could not be read: ${errorText(error)}`, ...warnings],
			...presetsFile === void 0 ? {} : { presetsFile }
		});
	}
	if (fileNames.length === 0) return new PromptLibrary({
		entries: [],
		categories: [],
		presets: snapshotPresets(),
		warnings: [`Prompt library snapshot directory "${directory}" contains no library JSON files.`, ...warnings],
		directory,
		...presetsFile === void 0 ? {} : { presetsFile }
	});
	const orderedNames = fileNames.includes(PROMPT_LIBRARY_BASE_FILE) ? [PROMPT_LIBRARY_BASE_FILE, ...fileNames.filter((name) => name !== PROMPT_LIBRARY_BASE_FILE)] : fileNames;
	const files = [];
	for (const name of orderedNames) try {
		const text = await readFile(path.join(directory, name), "utf8");
		files.push({
			name,
			value: JSON.parse(text)
		});
	} catch (error) {
		warnings.push(`Prompt library file "${name}" could not be read as JSON: ${errorText(error)}`);
	}
	const merged = mergePromptLibraryFiles(files);
	const presets = userPresets ?? await parsePresetsFile(path.join(directory, PROMPT_LIBRARY_PRESETS_FILE), warnings);
	return new PromptLibrary({
		entries: merged.entries,
		categories: merged.categories,
		presets,
		warnings: [...merged.warnings, ...warnings],
		directory,
		...presetsFile === void 0 ? {} : { presetsFile }
	});
}

//#endregion
//#region src/host/routes.ts
const API_PREFIX = "/image-studio";
const MAX_HTTP_BODY_BYTES = 64 * 1024 * 1024;
function json(res, status, value) {
	if (res.writableEnded) return;
	const body = Buffer.from(JSON.stringify(value));
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": body.byteLength,
		"cache-control": "no-store",
		...status === 413 ? { connection: "close" } : {}
	});
	res.end(body);
}
function success(res, data, status = 200) {
	json(res, status, {
		ok: true,
		data
	});
}
function method(req, expected) {
	invariant(req.method === expected, "METHOD_NOT_ALLOWED", `${req.method ?? "Unknown"} is not allowed for this route.`, 405);
}
async function bodyJson(req) {
	const declared = req.headers["content-length"];
	if (declared !== void 0) {
		const length = Number(declared);
		invariant(Number.isSafeInteger(length) && length >= 0, "INVALID_BODY", "Invalid Content-Length header.");
		if (length > MAX_HTTP_BODY_BYTES) {
			req.resume();
			throw new StudioError("BODY_TOO_LARGE", "JSON body exceeds the 64 MiB limit.", 413);
		}
	}
	const chunks = [];
	let total = 0;
	let tooLarge = false;
	try {
		for await (const chunk of req) {
			const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			total += bytes.byteLength;
			if (total > MAX_HTTP_BODY_BYTES) tooLarge = true;
			else if (!tooLarge) chunks.push(bytes);
		}
	} catch (error) {
		throw new StudioError("INVALID_BODY", "Request body could not be read completely.", 400, { cause: error });
	}
	if (tooLarge) throw new StudioError("BODY_TOO_LARGE", "JSON body exceeds the 64 MiB limit.", 413);
	if (total === 0) return {};
	const contentType = req.headers["content-type"] ?? "";
	invariant(/^application\/json(?:\s*;|\s*$)/i.test(contentType), "UNSUPPORTED_MEDIA_TYPE", "JSON endpoints require Content-Type: application/json.", 415);
	let parsed;
	try {
		parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch (error) {
		throw new StudioError("INVALID_JSON", "Request body is not valid JSON.", 400, { cause: error });
	}
	invariant(isRecord$1(parsed), "INVALID_INPUT", "Request JSON root must be an object.");
	return parsed;
}
function decodeSegment(value) {
	try {
		return decodeURIComponent(value);
	} catch (error) {
		throw new StudioError("INVALID_PATH", "Request path contains invalid percent encoding.", 400, { cause: error });
	}
}
function payload(body, key) {
	return isRecord$1(body[key]) ? body[key] : body;
}
function booleanOption(value, fallback, label) {
	if (value === void 0) return fallback;
	if (typeof value === "boolean") return value;
	if (value === "true" || value === "1") return true;
	if (value === "false" || value === "0") return false;
	throw new StudioError("INVALID_INPUT", `${label} must be boolean.`);
}
/** Optional non-negative integer query parameter, e.g. `offset` or `galleryLimit`. */
function queryInteger(url, name, fallback, minimum, maximum) {
	const raw = url.searchParams.get(name);
	if (raw === null || raw === "") return fallback;
	const value = Number(raw);
	invariant(Number.isSafeInteger(value) && value >= minimum && value <= maximum, "INVALID_INPUT", `${name} must be an integer from ${minimum} to ${maximum}.`);
	return value;
}
function queryText(url, name, maxLength) {
	const raw = url.searchParams.get(name);
	if (raw === null) return void 0;
	invariant(raw.length <= maxLength, "INVALID_INPUT", `${name} must be at most ${maxLength} characters.`);
	return raw;
}
const GALLERY_DEFAULT_LIMIT = 60;
const GALLERY_MAX_LIMIT = 100;
const STATE_MAX_GALLERY_LIMIT = 1e6;
/**
* @param connection - an already-resolved Connection service, or a resolver that is
* called per request. Pass the resolver when the Host may provide Connection after
* this plugin is activated; a fixed value is latched for the handler's lifetime.
*/
function createHttpHandler(store, generator, connection, library) {
	const promptLibrary = library ?? PromptLibrary.empty("Prompt library snapshot was not loaded for this HTTP handler.");
	const resolveConnection = typeof connection === "function" ? connection : () => connection;
	return async function handleImageStudio(req, res, peer) {
		try {
			if (peer === void 0) {
				const gate = resolveConnection();
				if (gate === void 0 || typeof gate.requestRejection !== "function") {
					json(res, 503, {
						ok: false,
						error: {
							code: "HTTP_AUTH_UNAVAILABLE",
							message: "Image Studio HTTP API is disabled because this Host does not provide the Connection authentication service. The image generation tools remain available."
						}
					});
					return;
				}
				const rejection = gate.requestRejection({ headers: req.headers });
				if (rejection !== void 0) {
					json(res, rejection, {
						ok: false,
						error: {
							code: rejection === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
							message: rejection === 401 ? "Authentication is required." : "This request is not allowed from its origin."
						}
					});
					return;
				}
			}
			const url = new URL(req.url ?? "/", "http://image-studio.local");
			const pathname = url.pathname;
			invariant(pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`), "NOT_FOUND", "Route not found.", 404);
			const route = pathname.slice(13) || "/";
			if (route === "/api/state") {
				method(req, "GET");
				const galleryLimit = queryInteger(url, "galleryLimit", void 0, 0, STATE_MAX_GALLERY_LIMIT);
				success(res, store.getState(galleryLimit !== void 0 ? { galleryLimit } : {}));
				return;
			}
			if (route === "/api/prompt-library") {
				method(req, "GET");
				const filter = {
					offset: queryInteger(url, "offset", 0, 0, Number.MAX_SAFE_INTEGER),
					limit: queryInteger(url, "limit", PROMPT_LIBRARY_DEFAULT_LIMIT, 1, PROMPT_LIBRARY_MAX_LIMIT)
				};
				const query = queryText(url, "query", 1e3);
				if (query !== void 0 && query !== "") filter.query = query;
				const category = queryText(url, "category", 200);
				if (category !== void 0 && category !== "") filter.category = category;
				success(res, promptLibrary.query(filter));
				return;
			}
			if (route === "/api/prompt-library/presets") {
				if (req.method === "POST") {
					const body = await bodyJson(req);
					await promptLibrary.savePreset(body.name, body.text);
					success(res, { presets: [...promptLibrary.presets] }, 201);
					return;
				}
				if (req.method === "DELETE") {
					const body = await bodyJson(req);
					invariant(await promptLibrary.deletePreset(body.name), "PRESET_NOT_FOUND", "Preset not found.", 404);
					success(res, { presets: [...promptLibrary.presets] });
					return;
				}
				method(req, "POST");
			}
			if (route === "/api/settings") {
				method(req, "PUT");
				const body = await bodyJson(req);
				const settings = isRecord$1(body.settings) ? body.settings : body;
				const patch = { moveImages: body.moveImages === void 0 ? settings.moveImages : body.moveImages };
				if (settings.defaultModelId !== void 0) patch.defaultModelId = settings.defaultModelId;
				if (settings.imageDirectory !== void 0) patch.imageDirectory = settings.imageDirectory;
				if (settings.autonomy !== void 0) patch.autonomy = settings.autonomy;
				success(res, await store.updateSettings(patch));
				return;
			}
			if (route === "/api/providers") {
				method(req, "POST");
				success(res, await store.addProvider(payload(await bodyJson(req), "provider")), 201);
				return;
			}
			const providerMatch = /^\/api\/providers\/([^/]+)$/.exec(route);
			if (providerMatch) {
				const id = decodeSegment(providerMatch[1]);
				if (req.method === "PUT") success(res, await store.updateProvider(id, payload(await bodyJson(req), "provider")));
				else if (req.method === "DELETE") {
					const body = await bodyJson(req);
					const cascadeQuery = url.searchParams.get("cascade");
					const cascade = booleanOption(body.cascade ?? cascadeQuery ?? void 0, false, "cascade");
					success(res, await store.deleteProvider(id, { cascade }));
				} else method(req, "PUT");
				return;
			}
			if (route === "/api/models") {
				method(req, "POST");
				success(res, await store.addModel(payload(await bodyJson(req), "model")), 201);
				return;
			}
			const modelMatch = /^\/api\/models\/([^/]+)$/.exec(route);
			if (modelMatch) {
				const id = decodeSegment(modelMatch[1]);
				if (req.method === "PUT") success(res, await store.updateModel(id, payload(await bodyJson(req), "model")));
				else if (req.method === "DELETE") {
					await store.deleteModel(id);
					success(res, null);
				} else method(req, "PUT");
				return;
			}
			if (route === "/api/generate") {
				method(req, "POST");
				const request = normalizeGenerateRequest(await bodyJson(req), "studio");
				success(res, await generator.generate(request));
				return;
			}
			if (route === "/api/gallery/scan") {
				method(req, "POST");
				await bodyJson(req);
				success(res, await store.scan());
				return;
			}
			if (route === "/api/gallery") {
				method(req, "GET");
				const query = queryText(url, "query", 1e3);
				const source = queryText(url, "source", 32);
				const modelId = queryText(url, "modelId", 128);
				if (source !== void 0 && source !== "") invariant([
					"chat",
					"studio",
					"import"
				].includes(source), "INVALID_INPUT", "source must be chat, studio, or import.");
				const filter = {
					...query !== void 0 ? { query } : {},
					...source !== void 0 && source !== "" ? { source } : {},
					...modelId !== void 0 && modelId !== "" ? { modelId } : {},
					offset: queryInteger(url, "offset", 0, 0, Number.MAX_SAFE_INTEGER),
					limit: queryInteger(url, "limit", GALLERY_DEFAULT_LIMIT, 1, GALLERY_MAX_LIMIT)
				};
				success(res, store.queryGallery(filter));
				return;
			}
			const galleryMatch = /^\/api\/gallery\/([^/]+)$/.exec(route);
			if (galleryMatch) {
				const id = decodeSegment(galleryMatch[1]);
				if (req.method === "GET") success(res, store.getGalleryImage(id));
				else if (req.method === "DELETE") {
					const body = await bodyJson(req);
					const queryValue = url.searchParams.has("deleteFile") ? url.searchParams.get("deleteFile") : url.searchParams.get("file");
					const deleteFile = booleanOption(body.deleteFile ?? body.file ?? queryValue, true, "deleteFile");
					success(res, await store.deleteImage(id, deleteFile));
				} else method(req, "GET");
				return;
			}
			if (route.startsWith("/media-thumbnail/")) {
				method(req, "GET");
				const rawName = route.slice(17);
				invariant(rawName && !rawName.includes("/"), "INVALID_FILE_NAME", "Only one indexed filename is allowed.", 403);
				const thumbnail = await store.readThumbnail(decodeSegment(rawName));
				if (thumbnail === void 0) {
					const { record, data } = await store.readMedia(decodeSegment(rawName));
					res.writeHead(200, {
						"content-type": record.mediaType,
						"content-length": data.byteLength,
						"cache-control": "private, max-age=3600",
						"x-content-type-options": "nosniff"
					});
					res.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
					return;
				}
				res.writeHead(200, {
					"content-type": "image/jpeg",
					"content-length": thumbnail.data.byteLength,
					"cache-control": "private, max-age=31536000, immutable",
					"x-content-type-options": "nosniff"
				});
				res.end(Buffer.from(thumbnail.data.buffer, thumbnail.data.byteOffset, thumbnail.data.byteLength));
				return;
			}
			if (route.startsWith("/media/")) {
				method(req, "GET");
				const rawName = route.slice(7);
				invariant(rawName && !rawName.includes("/"), "INVALID_FILE_NAME", "Only one indexed filename is allowed.", 403);
				const { record, data } = await store.readMedia(decodeSegment(rawName));
				res.writeHead(200, {
					"content-type": record.mediaType,
					"content-length": data.byteLength,
					"cache-control": "private, max-age=31536000, immutable",
					"x-content-type-options": "nosniff"
				});
				res.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
				return;
			}
			throw new StudioError("NOT_FOUND", "Route not found.", 404);
		} catch (error) {
			const safe = publicError(error);
			json(res, safe.status, {
				ok: false,
				error: {
					code: safe.code,
					message: safe.message
				}
			});
		}
	};
}
/** Authenticate every route through DSH Connection's Host/Origin and browser-session checks. */
function registerHttpRoutes(ctx, store, generator, connection, library) {
	const handler = createHttpHandler(store, generator, connection, library);
	return ctx.webServer.register({
		kind: "prefix",
		path: API_PREFIX,
		handler
	});
}

//#endregion
//#region src/host/store.ts
const THUMBNAIL_MAX_EDGE = 480;
/** A default model is only usable when its provider and the model itself are enabled. */
function usableDefaultModelId(settings, id) {
	if (!id) return false;
	const model = settings.models.find((item) => item.id === id);
	if (!model || !model.enabled) return false;
	return settings.providers.find((item) => item.id === model.providerId)?.enabled === true;
}
/** Drop a default that stopped being usable (deleted/disabled model or provider). */
function clearUnusableDefault(settings) {
	if (settings.defaultModelId !== void 0 && !usableDefaultModelId(settings, settings.defaultModelId)) {
		const next = { ...settings };
		delete next.defaultModelId;
		return next;
	}
	return settings;
}
function clone(value) {
	return structuredClone(value);
}
function mediaUrl(fileName) {
	return `/image-studio/media/${encodeURIComponent(fileName)}`;
}
function thumbnailFileName(fileName) {
	return `${fileName}.thumb.jpg`;
}
function thumbnailUrl(fileName) {
	return `/image-studio/media-thumbnail/${encodeURIComponent(fileName)}`;
}
/** Publish a derivative atomically, refusing symlinks and preserving any previous valid copy. */
async function writeThumbnailAtomic(directory, fileName, data) {
	const target = directChild(directory, thumbnailFileName(fileName));
	const temporary = directChild(directory, `.${thumbnailFileName(fileName)}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, data, {
			flag: "wx",
			mode: 384
		});
		await rename(temporary, target);
	} finally {
		await unlink(temporary).catch(() => void 0);
	}
}
async function renderThumbnail(data, width, height) {
	const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(width, height));
	const targetWidth = Math.max(1, Math.round(width * scale));
	const targetHeight = Math.max(1, Math.round(height * scale));
	const rendered = await sharp(data, {
		limitInputPixels: 1e8,
		animated: false
	}).rotate().resize(targetWidth, targetHeight, { fit: "fill" }).jpeg({
		quality: 78,
		mozjpeg: true
	}).toBuffer();
	return {
		data: new Uint8Array(rendered),
		width: targetWidth,
		height: targetHeight
	};
}
function publicProvider(provider) {
	const { apiKey: _apiKey, headers: _headers, ...safe } = provider;
	return {
		...clone(safe),
		hasApiKey: Boolean(_apiKey),
		headerNames: Object.keys(provider.headers ?? {})
	};
}
async function writeJsonAtomic(fileName, value) {
	const temporary = path.join(path.dirname(fileName), `.${path.basename(fileName)}.${process.pid}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
			encoding: "utf8",
			flag: "wx",
			mode: 384
		});
		await rename(temporary, fileName);
	} catch (error) {
		try {
			await unlink(temporary);
		} catch {}
		throw error;
	}
}
function optionalText(value, label) {
	if (value === void 0) return void 0;
	invariant(typeof value === "string" && value.length <= 4096, "STORE_CORRUPT", `Invalid ${label} in gallery.json.`, 500);
	return value;
}
function loadedGallery(input) {
	invariant(Array.isArray(input), "STORE_CORRUPT", "gallery.json must contain an array.", 500);
	const ids = /* @__PURE__ */ new Set();
	const names = /* @__PURE__ */ new Set();
	return input.map((item) => {
		invariant(isRecord$1(item), "STORE_CORRUPT", "Invalid gallery record.", 500);
		const id = optionalText(item.id, "id");
		const fileName = optionalText(item.fileName, "fileName");
		invariant(id && fileName && !ids.has(id) && !names.has(fileName), "STORE_CORRUPT", "Duplicate or missing gallery identity.", 500);
		safeFileName(fileName);
		ids.add(id);
		names.add(fileName);
		invariant([
			"image/png",
			"image/jpeg",
			"image/webp",
			"image/gif"
		].includes(String(item.mediaType)), "STORE_CORRUPT", "Invalid gallery media type.", 500);
		invariant(Number.isSafeInteger(item.bytes) && item.bytes > 0, "STORE_CORRUPT", "Invalid gallery byte count.", 500);
		invariant(typeof item.prompt === "string" && item.prompt.length <= 32768, "STORE_CORRUPT", "Invalid gallery prompt.", 500);
		invariant([
			"chat",
			"studio",
			"import"
		].includes(String(item.source)), "STORE_CORRUPT", "Invalid gallery source.", 500);
		invariant(typeof item.createdAt === "number" && Number.isFinite(item.createdAt) && item.createdAt > 0, "STORE_CORRUPT", "Invalid gallery timestamp.", 500);
		invariant(isRecord$1(item.params), "STORE_CORRUPT", "Invalid gallery parameters.", 500);
		const params = {};
		for (const [key, value] of Object.entries(item.params)) {
			invariant([
				"string",
				"number",
				"boolean"
			].includes(typeof value), "STORE_CORRUPT", "Invalid gallery parameter value.", 500);
			params[key] = value;
		}
		const record = {
			id,
			fileName,
			mediaType: item.mediaType,
			bytes: item.bytes,
			prompt: item.prompt,
			params,
			source: item.source,
			createdAt: item.createdAt,
			url: mediaUrl(fileName),
			...optionalText(item.thumbnailUrl, "thumbnailUrl") !== void 0 ? { thumbnailUrl: optionalText(item.thumbnailUrl, "thumbnailUrl") } : {},
			...typeof item.thumbnailWidth === "number" && Number.isInteger(item.thumbnailWidth) && item.thumbnailWidth > 0 ? { thumbnailWidth: item.thumbnailWidth } : {},
			...typeof item.thumbnailHeight === "number" && Number.isInteger(item.thumbnailHeight) && item.thumbnailHeight > 0 ? { thumbnailHeight: item.thumbnailHeight } : {}
		};
		for (const key of [
			"negativePrompt",
			"providerId",
			"providerName",
			"modelId",
			"modelName",
			"sessionId"
		]) {
			const value = optionalText(item[key], key);
			if (value !== void 0) record[key] = value;
		}
		for (const key of ["width", "height"]) if (item[key] !== void 0) {
			invariant(Number.isInteger(item[key]) && item[key] > 0, "STORE_CORRUPT", `Invalid gallery ${key}.`, 500);
			record[key] = item[key];
		}
		if (item.references !== void 0) {
			invariant(Array.isArray(item.references), "STORE_CORRUPT", "Invalid gallery references.", 500);
			record.references = item.references.map((reference) => {
				invariant(isRecord$1(reference) && typeof reference.type === "string" && typeof reference.label === "string", "STORE_CORRUPT", "Invalid gallery reference.", 500);
				return {
					type: reference.type,
					label: reference.label,
					...typeof reference.role === "string" ? { role: reference.role } : {}
				};
			});
		}
		return record;
	});
}
var Store = class {
	dataRoot;
	settingsFile;
	galleryFile;
	maxImageBytes;
	writeFileImpl;
	settings;
	settingsRevision = 0;
	gallery = [];
	initialized = false;
	mutationTail = Promise.resolve();
	constructor(options) {
		invariant(path.isAbsolute(options.dataRoot), "INVALID_DATA_ROOT", "Image Studio data root must be absolute.");
		this.dataRoot = path.resolve(options.dataRoot);
		this.settingsFile = path.join(this.dataRoot, "settings.json");
		this.galleryFile = path.join(this.dataRoot, "gallery.json");
		this.maxImageBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES;
		this.writeFileImpl = options.writeFileImpl ?? writeFile;
	}
	async init() {
		await mkdir(this.dataRoot, {
			recursive: true,
			mode: 448
		});
		let settingsInput;
		let galleryInput;
		try {
			settingsInput = JSON.parse(await readFile(this.settingsFile, "utf8"));
		} catch (error) {
			if (error.code !== "ENOENT") {
				if (error instanceof SyntaxError) throw new StudioError("STORE_CORRUPT", "settings.json is not valid JSON.", 500);
				throw error;
			}
		}
		try {
			galleryInput = JSON.parse(await readFile(this.galleryFile, "utf8"));
		} catch (error) {
			if (error.code !== "ENOENT") {
				if (error instanceof SyntaxError) throw new StudioError("STORE_CORRUPT", "gallery.json is not valid JSON.", 500);
				throw error;
			}
		}
		const defaultDirectory = path.join(this.dataRoot, "images");
		if (settingsInput === void 0) {
			this.settings = {
				providers: [],
				models: [],
				imageDirectory: defaultDirectory,
				autonomy: "smart"
			};
			await writeJsonAtomic(this.settingsFile, this.settings);
		} else {
			invariant(isRecord$1(settingsInput), "STORE_CORRUPT", "settings.json must contain an object.", 500);
			const providers = Array.isArray(settingsInput.providers) ? settingsInput.providers.map((provider) => normalizeProvider(provider)) : [];
			const models = Array.isArray(settingsInput.models) ? settingsInput.models.map((model) => normalizeModel(model, providers, void 0, { validatePollingOrigin: false })) : [];
			const imageDirectory = settingsInput.imageDirectory ?? defaultDirectory;
			invariant(typeof imageDirectory === "string" && path.isAbsolute(imageDirectory), "STORE_CORRUPT", "settings.json imageDirectory must be absolute.", 500);
			this.settings = {
				providers,
				models,
				imageDirectory: path.resolve(imageDirectory),
				autonomy: autonomy(settingsInput.autonomy ?? "smart")
			};
			const defaultModelId = optionalText(settingsInput.defaultModelId, "defaultModelId");
			if (defaultModelId && usableDefaultModelId(this.settings, defaultModelId)) this.settings.defaultModelId = defaultModelId;
		}
		this.gallery = galleryInput === void 0 ? [] : loadedGallery(galleryInput);
		if (galleryInput === void 0) await writeJsonAtomic(this.galleryFile, this.gallery);
		await mkdir(this.settings.imageDirectory, { recursive: true });
		this.initialized = true;
	}
	ready() {
		invariant(this.initialized, "STORE_NOT_READY", "Image Studio Store is not initialized.", 500);
	}
	exclusive(operation) {
		this.ready();
		const result = this.mutationTail.then(operation, operation);
		this.mutationTail = result.then(() => void 0, () => void 0);
		return result;
	}
	async persistSettings(next) {
		await writeJsonAtomic(this.settingsFile, next);
		this.settings = next;
		this.settingsRevision += 1;
	}
	async persistGallery(next) {
		await writeJsonAtomic(this.galleryFile, next);
		this.gallery = next;
	}
	getSettings() {
		this.ready();
		return clone(this.settings);
	}
	/** Current configuration version; bumped on every persisted settings mutation. */
	getSettingsRevision() {
		this.ready();
		return this.settingsRevision;
	}
	/** Consistent settings + revision pair, used to bind confirmation fingerprints. */
	getSettingsSnapshot() {
		this.ready();
		return {
			settings: clone(this.settings),
			revision: this.settingsRevision
		};
	}
	getState(options = {}) {
		this.ready();
		const galleryTotal = this.gallery.length;
		const limit = options.galleryLimit;
		const ordered = limit === void 0 ? [...this.gallery].sort((left, right) => right.createdAt - left.createdAt) : [...this.gallery].sort((left, right) => right.createdAt - left.createdAt).slice(0, Math.max(0, limit));
		return {
			settings: {
				...clone({
					...this.settings,
					providers: []
				}),
				providers: this.settings.providers.map(publicProvider),
				models: clone(this.settings.models)
			},
			gallery: clone(ordered),
			galleryTotal,
			dataRoot: this.dataRoot
		};
	}
	getGalleryImage(id) {
		this.ready();
		const image = this.gallery.find((item) => item.id === id);
		invariant(image, "GALLERY_NOT_FOUND", "Gallery image not found.", 404);
		return clone(image);
	}
	/**
	* One page of the gallery plus the count of every match before pagination.
	* `modelId` filters on the stored real model id, never on a display name.
	*/
	queryGallery(query = {}) {
		this.ready();
		const offset = query.offset ?? 0;
		const limit = query.limit ?? 100;
		const needle = query.query?.trim().toLocaleLowerCase();
		const matches = this.gallery.filter((image) => !needle || `${image.prompt}\n${image.modelName ?? ""}\n${image.providerName ?? ""}\n${image.fileName}`.toLocaleLowerCase().includes(needle)).filter((image) => !query.modelId || image.modelId === query.modelId).filter((image) => !query.source || image.source === query.source).sort((left, right) => right.createdAt - left.createdAt);
		return {
			images: clone(matches.slice(offset, offset + limit)),
			total: matches.length,
			offset,
			limit
		};
	}
	listGallery(filter = {}) {
		return this.queryGallery({
			...filter.query !== void 0 ? { query: filter.query } : {},
			...filter.modelId !== void 0 ? { modelId: filter.modelId } : {},
			...filter.source !== void 0 ? { source: filter.source } : {},
			limit: filter.limit ?? 100
		}).images;
	}
	async addProvider(input) {
		return this.exclusive(async () => {
			const provider = normalizeProvider(input);
			invariant(!this.settings.providers.some((item) => item.id === provider.id), "PROVIDER_EXISTS", "Provider id already exists.", 409);
			await this.persistSettings({
				...this.settings,
				providers: [...this.settings.providers, provider]
			});
			return publicProvider(provider);
		});
	}
	async updateProvider(id, input) {
		return this.exclusive(async () => {
			const existing = this.settings.providers.find((item) => item.id === id);
			invariant(existing, "PROVIDER_NOT_FOUND", "Provider not found.", 404);
			const provider = normalizeProvider(input, existing);
			const next = clearUnusableDefault({
				...this.settings,
				providers: this.settings.providers.map((item) => item.id === id ? provider : item)
			});
			await this.persistSettings(next);
			return publicProvider(provider);
		});
	}
	/**
	* Delete a provider. Without `cascade`, dependent models make this a 409 so nothing is
	* half-removed. With `cascade` (what the Web editor always declares) the provider and
	* its models are removed in one settings write, and a default model that belonged to
	* them is cleared in that same transaction.
	*/
	async deleteProvider(id, options = {}) {
		return this.exclusive(async () => {
			invariant(this.settings.providers.some((item) => item.id === id), "PROVIDER_NOT_FOUND", "Provider not found.", 404);
			const removedModelIds = this.settings.models.filter((model) => model.providerId === id).map((model) => model.id);
			if (removedModelIds.length > 0 && options.cascade !== true) throw new StudioError("PROVIDER_IN_USE", `Provider still owns ${removedModelIds.length} model(s). Retry with cascade: true to delete the provider and its models together.`, 409);
			const removed = new Set(removedModelIds);
			const next = clearUnusableDefault({
				...this.settings,
				providers: this.settings.providers.filter((item) => item.id !== id),
				models: this.settings.models.filter((model) => !removed.has(model.id))
			});
			await this.persistSettings(next);
			return {
				providerId: id,
				removedModelIds
			};
		});
	}
	async addModel(input) {
		return this.exclusive(async () => {
			const model = normalizeModel(input, this.settings.providers);
			invariant(!this.settings.models.some((item) => item.id === model.id), "MODEL_EXISTS", "Model id already exists.", 409);
			await this.persistSettings({
				...this.settings,
				models: [...this.settings.models, model]
			});
			return clone(model);
		});
	}
	async updateModel(id, input) {
		return this.exclusive(async () => {
			const existing = this.settings.models.find((item) => item.id === id);
			invariant(existing, "MODEL_NOT_FOUND", "Model not found.", 404);
			const model = normalizeModel(input, this.settings.providers, existing);
			const next = clearUnusableDefault({
				...this.settings,
				models: this.settings.models.map((item) => item.id === id ? model : item)
			});
			await this.persistSettings(next);
			return clone(model);
		});
	}
	async deleteModel(id) {
		return this.exclusive(async () => {
			invariant(this.settings.models.some((item) => item.id === id), "MODEL_NOT_FOUND", "Model not found.", 404);
			const next = clearUnusableDefault({
				...this.settings,
				models: this.settings.models.filter((item) => item.id !== id)
			});
			await this.persistSettings(next);
		});
	}
	async updateSettings(patch) {
		return this.exclusive(async () => {
			const next = clone(this.settings);
			if (patch.defaultModelId !== void 0) if (patch.defaultModelId === null || patch.defaultModelId === "") delete next.defaultModelId;
			else {
				invariant(typeof patch.defaultModelId === "string" && usableDefaultModelId(next, patch.defaultModelId), "MODEL_NOT_FOUND", "Default model must exist, be enabled, and belong to an enabled provider.", 404);
				next.defaultModelId = patch.defaultModelId;
			}
			if (patch.autonomy !== void 0) next.autonomy = autonomy(patch.autonomy);
			const previousDirectory = next.imageDirectory;
			let newDirectory = previousDirectory;
			if (patch.imageDirectory !== void 0) {
				invariant(typeof patch.imageDirectory === "string" && path.isAbsolute(patch.imageDirectory), "INVALID_IMAGE_DIRECTORY", "imageDirectory must be an absolute path.");
				newDirectory = path.resolve(patch.imageDirectory);
			}
			invariant(patch.moveImages === void 0 || typeof patch.moveImages === "boolean", "INVALID_INPUT", "moveImages must be boolean.");
			const changed = newDirectory !== previousDirectory;
			if (changed && patch.moveImages) {
				const copied = await this.migrateGallery(previousDirectory, newDirectory);
				next.imageDirectory = newDirectory;
				try {
					await this.persistSettings(next);
				} catch (error) {
					await Promise.all(copied.map((file) => unlink(file).catch(() => void 0)));
					throw error;
				}
				const cleanupFailures = await this.removeOldCopies(previousDirectory);
				return {
					...this.getState(),
					movedImages: copied.length,
					previousImageDirectory: previousDirectory,
					notice: cleanupFailures.length ? `Gallery moved to ${newDirectory}. ${cleanupFailures.length} old file(s) could not be removed; the active gallery is complete, but duplicate old copies remain.` : `Moved ${copied.length} indexed image(s) to ${newDirectory}; media links remain unchanged.`
				};
			}
			if (changed) {
				await mkdir(newDirectory, { recursive: true });
				next.imageDirectory = newDirectory;
				await this.persistSettings(next);
				return {
					...this.getState(),
					previousImageDirectory: previousDirectory,
					movedImages: 0,
					notice: `Image directory changed without moving files. Old images remain in ${previousDirectory}; existing index entries will be unavailable until their files are placed directly in ${newDirectory}.`
				};
			}
			await this.persistSettings(next);
			return {
				...this.getState(),
				movedImages: 0
			};
		});
	}
	async migrateGallery(oldDirectory, newDirectory) {
		await mkdir(newDirectory, { recursive: true });
		const sources = this.gallery.map((image) => ({
			image,
			source: directChild(oldDirectory, image.fileName)
		}));
		try {
			for (const { image, source } of sources) {
				await verifiedDirectChild(oldDirectory, image.fileName);
				const details = await stat(source);
				invariant(details.isFile() && details.size <= this.maxImageBytes, "IMAGE_MIGRATION_FAILED", `Cannot migrate ${image.fileName}: missing, invalid, or too large.`, 409);
				const destination = directChild(newDirectory, image.fileName);
				try {
					await stat(destination);
					throw new StudioError("IMAGE_MIGRATION_CONFLICT", `Destination already contains ${image.fileName}; no settings were changed.`, 409);
				} catch (error) {
					if (error.code !== "ENOENT") throw error;
				}
			}
		} catch (error) {
			if (error instanceof StudioError) throw error;
			throw new StudioError("IMAGE_MIGRATION_FAILED", "Source gallery could not be read completely; no settings or files were changed.", 409, { cause: error });
		}
		const copied = [];
		try {
			for (const { image, source } of sources) {
				const destination = directChild(newDirectory, image.fileName);
				await copyFile(source, destination, constants.COPYFILE_EXCL);
				copied.push(destination);
			}
		} catch (error) {
			await Promise.all(copied.map((file) => unlink(file).catch(() => void 0)));
			throw new StudioError("IMAGE_MIGRATION_FAILED", "Could not copy the complete gallery; settings were not changed and copied files were rolled back.", 409, { cause: error });
		}
		return copied;
	}
	async removeOldCopies(oldDirectory) {
		const failed = [];
		for (const image of this.gallery) try {
			await unlink(directChild(oldDirectory, image.fileName));
			if (image.thumbnailUrl) try {
				await unlink(directChild(oldDirectory, thumbnailFileName(image.fileName)));
			} catch {}
		} catch {
			failed.push(image.fileName);
		}
		return failed;
	}
	async saveImage(input) {
		const [record] = await this.saveImages([input]);
		return record;
	}
	/** Publish one atomic gallery-index batch only after every input has passed validation. */
	async saveImages(inputs) {
		if (inputs.length === 0) return [];
		return this.exclusive(async () => {
			const prepared = [];
			for (const input of inputs) {
				invariant(typeof input.prompt === "string" && input.prompt.length <= 32768, "INVALID_INPUT", "Invalid image prompt.");
				invariant([
					"chat",
					"studio",
					"import"
				].includes(input.source), "INVALID_INPUT", "Invalid gallery source.");
				const info = detectImage(input.data, this.maxImageBytes);
				const fileName = `${Date.now()}-${randomUUID()}.${info.extension}`;
				const thumbnail = await renderThumbnail(input.data, info.width, info.height).catch(() => void 0);
				prepared.push({
					input,
					info,
					fileName,
					target: directChild(this.settings.imageDirectory, fileName),
					thumbnailTarget: directChild(this.settings.imageDirectory, thumbnailFileName(fileName)),
					...thumbnail ? { thumbnail } : {}
				});
			}
			const records = prepared.map(({ input, info, fileName, thumbnail }) => ({
				id: randomUUID(),
				fileName,
				mediaType: info.mediaType,
				bytes: input.data.byteLength,
				width: info.width,
				height: info.height,
				prompt: input.prompt,
				...input.negativePrompt ? { negativePrompt: input.negativePrompt } : {},
				...input.provider ? {
					providerId: input.provider.id,
					providerName: input.provider.name
				} : {},
				...input.model ? {
					modelId: input.model.id,
					modelName: input.model.name
				} : {},
				params: clone(input.params),
				source: input.source,
				...input.sessionId ? { sessionId: input.sessionId } : {},
				...input.references?.length ? { references: clone(input.references) } : {},
				createdAt: Date.now(),
				url: mediaUrl(fileName),
				...thumbnail ? {
					thumbnailUrl: thumbnailUrl(fileName),
					thumbnailWidth: thumbnail.width,
					thumbnailHeight: thumbnail.height
				} : {}
			}));
			await mkdir(this.settings.imageDirectory, { recursive: true });
			const written = prepared.flatMap((item) => [item.target, ...item.thumbnail ? [item.thumbnailTarget] : []]);
			try {
				for (const item of prepared) {
					await this.writeFileImpl(item.target, item.input.data, {
						flag: "wx",
						mode: 384
					});
					if (item.thumbnail) await writeThumbnailAtomic(this.settings.imageDirectory, item.fileName, item.thumbnail.data);
				}
				await this.persistGallery([...this.gallery, ...records]);
			} catch (error) {
				await Promise.all(written.map((file) => unlink(file).catch(() => void 0)));
				throw error;
			}
			return clone(records);
		});
	}
	async mediaPath(fileName) {
		safeFileName(fileName);
		const record = this.gallery.find((item) => item.fileName === fileName);
		invariant(record, "MEDIA_NOT_INDEXED", "Only filenames present in the gallery index can be served.", 404);
		const filePath = await verifiedDirectChild(this.settings.imageDirectory, fileName);
		const details = await stat(filePath);
		invariant(details.isFile() && details.size <= this.maxImageBytes, "MEDIA_UNAVAILABLE", "Gallery media is unavailable or exceeds the size limit.", 409);
		return {
			record,
			path: filePath
		};
	}
	async readMedia(fileName) {
		this.ready();
		const { record, path: filePath } = await this.mediaPath(fileName);
		const data = await readFile(filePath);
		const info = detectImage(data, this.maxImageBytes);
		invariant(info.mediaType === record.mediaType && data.byteLength === record.bytes && (record.width === void 0 || info.width === record.width) && (record.height === void 0 || info.height === record.height), "MEDIA_MISMATCH", "Gallery media bytes no longer match their index metadata.", 409);
		return {
			record: clone(record),
			data
		};
	}
	/** Thumbnails are JPEG derivatives; an absent file simply falls back to the original. */
	async readThumbnail(fileName) {
		this.ready();
		if (!this.gallery.find((item) => item.fileName === fileName && item.thumbnailUrl)?.thumbnailUrl) return void 0;
		try {
			const filePath = await verifiedDirectChild(this.settings.imageDirectory, thumbnailFileName(fileName));
			const details = await lstat(filePath);
			if (!details.isFile() || details.isSymbolicLink() || details.size <= 0 || details.size > 1024 * 1024) return void 0;
			const data = await readFile(filePath);
			try {
				if (detectImage(data, 1024 * 1024).mediaType !== "image/jpeg") return void 0;
			} catch {
				return;
			}
			return { data };
		} catch {
			return;
		}
	}
	async readGalleryReference(id) {
		const record = this.getGalleryImage(id);
		return this.readMedia(record.fileName);
	}
	async deleteImage(id, deleteFile) {
		return this.exclusive(async () => {
			const record = this.getGalleryImage(id);
			let filePath;
			if (deleteFile) try {
				filePath = (await this.mediaPath(record.fileName)).path;
			} catch (error) {
				if (error.code !== "ENOENT" && !(error instanceof StudioError && error.status === 404)) throw error;
			}
			const previousGallery = this.gallery;
			await this.persistGallery(this.gallery.filter((item) => item.id !== id));
			if (!deleteFile || filePath === void 0) return {
				image: record,
				fileDeleted: false,
				...deleteFile ? { notice: "Index entry removed; its file was already missing." } : {}
			};
			try {
				await unlink(filePath);
				if (record.thumbnailUrl) try {
					await unlink(directChild(this.settings.imageDirectory, thumbnailFileName(record.fileName)));
				} catch {}
				return {
					image: record,
					fileDeleted: true
				};
			} catch (error) {
				try {
					await this.persistGallery(previousGallery);
				} catch (rollbackError) {
					throw new StudioError("GALLERY_DELETE_FAILED", "Image file removal failed and the gallery index could not be restored.", 500, { cause: rollbackError });
				}
				if (error.code !== "ENOENT" && !(error instanceof StudioError && error.status === 404)) throw error;
				return {
					image: record,
					fileDeleted: false,
					notice: "Index entry removed; its file was already missing."
				};
			}
		});
	}
	async scan() {
		return this.exclusive(async () => {
			await mkdir(this.settings.imageDirectory, { recursive: true });
			const entries = await readdir(this.settings.imageDirectory, { withFileTypes: true });
			const next = clone(this.gallery);
			let added = 0;
			let updated = 0;
			for (const entry of entries) {
				if (!entry.isFile() || entry.name.endsWith(".thumb.jpg") || !/\.(?:png|jpe?g|webp|gif)$/i.test(entry.name)) continue;
				try {
					safeFileName(entry.name);
				} catch {
					continue;
				}
				const filePath = directChild(this.settings.imageDirectory, entry.name);
				try {
					const details = await stat(filePath);
					if (!details.isFile() || details.size <= 0 || details.size > this.maxImageBytes) continue;
					const data = await readFile(filePath);
					const info = detectImage(data, this.maxImageBytes);
					const index = next.findIndex((image) => image.fileName === entry.name);
					if (index >= 0) {
						const old = next[index];
						const url = mediaUrl(entry.name);
						const changed = old.mediaType !== info.mediaType || old.bytes !== data.byteLength || old.width !== info.width || old.height !== info.height || old.url !== url;
						if (!changed && old.thumbnailUrl && await this.readThumbnail(entry.name)) continue;
						const thumbnail = await renderThumbnail(data, info.width, info.height).catch(() => void 0);
						if (thumbnail) try {
							await writeThumbnailAtomic(this.settings.imageDirectory, entry.name, thumbnail.data);
						} catch {}
						if (changed || Boolean(old.thumbnailUrl) !== Boolean(thumbnail)) {
							next[index] = {
								...old,
								mediaType: info.mediaType,
								bytes: data.byteLength,
								width: info.width,
								height: info.height,
								url,
								...thumbnail ? {
									thumbnailUrl: thumbnailUrl(entry.name),
									thumbnailWidth: thumbnail.width,
									thumbnailHeight: thumbnail.height
								} : {}
							};
							updated += 1;
						}
					} else {
						const thumbnail = await renderThumbnail(data, info.width, info.height).catch(() => void 0);
						if (thumbnail) try {
							await writeThumbnailAtomic(this.settings.imageDirectory, entry.name, thumbnail.data);
						} catch {}
						next.push({
							id: randomUUID(),
							fileName: entry.name,
							mediaType: info.mediaType,
							bytes: data.byteLength,
							width: info.width,
							height: info.height,
							prompt: "",
							params: {},
							source: "import",
							createdAt: Math.max(1, Math.floor(details.birthtimeMs || details.mtimeMs)),
							url: mediaUrl(entry.name),
							...thumbnail ? {
								thumbnailUrl: thumbnailUrl(entry.name),
								thumbnailWidth: thumbnail.width,
								thumbnailHeight: thumbnail.height
							} : {}
						});
						added += 1;
					}
				} catch {}
			}
			if (added || updated) await this.persistGallery(next);
			return {
				added,
				updated,
				total: next.length,
				state: this.getState()
			};
		});
	}
};

//#endregion
//#region src/host/tools.ts
const openObject = {
	type: "object",
	additionalProperties: true
};
const imagesOutput = {
	type: "object",
	properties: { images: {
		type: "array",
		items: openObject
	} },
	required: ["images"],
	additionalProperties: false
};
function argsObject(args, allowed = []) {
	const value = objectInput(args, "Tool arguments");
	for (const key of Object.keys(value)) invariant(allowed.includes(key), "INVALID_ARGS", `Unknown tool argument: ${key}.`);
	return value;
}
function text(value) {
	return [{
		type: "text",
		text: typeof value === "string" ? value : JSON.stringify(value, null, 2)
	}];
}
function canonical(value) {
	return JSON.parse(JSON.stringify(value));
}
function confirmation(policy) {
	if (policy === "always") return "Always ask for explicit user confirmation before every paid or unpaid image-generation call; do not generate until the user confirms.";
	if (policy === "never") return "Never add a confirmation step: execute a valid generation request directly when the user asks for it.";
	return "Smart policy: explicit user instructions are executed directly. For proactive creation with ambiguous intent, unusual cost or quantity, or likely mismatch with user expectations, ask first when useful. Do not ask mechanically every time, and do not avoid all questions.";
}
const generateOutputSchema = {
	type: "object",
	properties: {
		images: {
			type: "array",
			items: {
				type: "object",
				properties: {
					record: openObject,
					attachment: openObject
				},
				required: ["record"],
				additionalProperties: false
			}
		},
		modelId: { type: "string" },
		modelName: { type: "string" },
		providerName: { type: "string" }
	},
	required: [
		"images",
		"modelId",
		"modelName",
		"providerName"
	],
	additionalProperties: false
};
function presentation(value) {
	return { images: value.images.map((image) => ({
		id: image.record.id,
		fileName: image.record.fileName,
		url: image.record.url,
		mediaType: image.record.mediaType,
		width: image.attachment?.width ?? image.record.width ?? 0,
		height: image.attachment?.height ?? image.record.height ?? 0,
		bytes: image.record.bytes,
		prompt: image.record.prompt,
		modelName: image.record.modelName ?? value.modelName
	})) };
}
function galleryLines(images) {
	if (!images.length) return "No gallery images matched.";
	return images.map((image) => `${image.id} | ${image.fileName} | ${image.modelName ?? image.source} | ${image.prompt || "(imported image)"}`).join("\n");
}
function createTools(store, generator) {
	return [
		{
			name: "image_studio_catalog",
			description: "List enabled Image Studio models, dynamic parameter fields, reference modes, default model, and the current confirmation policy. Read this before choosing a model. smart: explicit instructions proceed directly, while ambiguous proactive/costly/unusual requests may warrant a question; always: ask before every generation; never: do not add confirmation. The policy is guidance, not a hard-coded popup.",
			parameters: {
				type: "object",
				properties: {},
				additionalProperties: false
			},
			output: {
				schema: openObject,
				render: (_args, value) => text(value)
			},
			async execute(args) {
				argsObject(args);
				const state = store.getState();
				const enabledProviders = new Map(state.settings.providers.filter((provider) => provider.enabled).map((provider) => [provider.id, provider]));
				const models = state.settings.models.filter((model) => model.enabled && enabledProviders.has(model.providerId)).map((model) => ({
					...model,
					provider: enabledProviders.get(model.providerId)
				}));
				return canonical({
					autonomy: state.settings.autonomy,
					confirmation: confirmation(state.settings.autonomy),
					...state.settings.defaultModelId ? { defaultModelId: state.settings.defaultModelId } : {},
					models
				});
			}
		},
		{
			name: "image_studio_session_images",
			description: "List image blocks available in the current DSH session surface, with exact messageId and attachmentId for image_studio_generate references. latest marks only the most recent role=user, source.kind=user message containing images; message references may target any surface role, including tool results.",
			parameters: {
				type: "object",
				properties: { messageId: {
					type: "string",
					description: "Optional exact message id filter."
				} },
				additionalProperties: false
			},
			output: {
				schema: imagesOutput,
				render: (_args, value) => text(value)
			},
			async execute(args, exec) {
				const argsValue = argsObject(args, ["messageId"]);
				if (argsValue.messageId !== void 0) invariant(typeof argsValue.messageId === "string" && argsValue.messageId.length > 0, "INVALID_ARGS", "messageId must be non-empty.");
				const session = exec.agent?.session;
				invariant(session, "SESSION_UNAVAILABLE", "This tool requires an active DSH agent session.", 409);
				return { images: (await deriveSessionImages(session)).map((entry) => entry.info).filter((image) => !argsValue.messageId || image.messageId === argsValue.messageId) };
			}
		},
		{
			name: "image_studio_generate",
			description: "Generate image(s) with an enabled catalog model and save them to the shared gallery and DSH attachments. First inspect image_studio_catalog for dynamic params and confirmation policy. smart: follow explicit instructions directly; ask only when proactive intent is ambiguous or cost/quantity is unusual; neither ask every time nor never ask. always: obtain user confirmation before this call; never: proceed without an added confirmation. References support latest (genuine latest user-authored image message), message (exact messageId on any role, optional exact attachmentId), and gallery ids. Upload is intentionally unavailable to AI.",
			parameters: {
				type: "object",
				properties: {
					modelId: {
						type: "string",
						description: "Enabled catalog model id; omit to use the default."
					},
					prompt: {
						type: "string",
						description: "Non-empty image prompt."
					},
					params: {
						type: "object",
						additionalProperties: true,
						description: "Dynamic values keyed by the selected model fields."
					},
					confirmationToken: {
						type: "string",
						description: "Only when the catalog reports autonomy \"always\": the one-time token returned by the previous refused call. Omit it to receive the confirmation challenge; the retry must repeat identical arguments."
					},
					references: {
						type: "array",
						items: { oneOf: [
							{
								type: "object",
								properties: {
									type: {
										type: "string",
										const: "latest"
									},
									role: { type: "string" }
								},
								required: ["type"],
								additionalProperties: false
							},
							{
								type: "object",
								properties: {
									type: {
										type: "string",
										const: "message"
									},
									messageId: { type: "string" },
									attachmentId: { type: "string" },
									role: { type: "string" }
								},
								required: ["type", "messageId"],
								additionalProperties: false
							},
							{
								type: "object",
								properties: {
									type: {
										type: "string",
										const: "gallery"
									},
									id: { type: "string" },
									role: { type: "string" }
								},
								required: ["type", "id"],
								additionalProperties: false
							}
						] }
					}
				},
				required: ["prompt"],
				additionalProperties: false
			},
			output: {
				schema: generateOutputSchema,
				render: (_args, value) => {
					const content = [{
						type: "text",
						text: `Generated ${value.images.length} image(s) with ${value.modelName} (${value.providerName}). Gallery ids: ${value.images.map((image) => image.record.id).join(", ")}`
					}];
					for (const image of value.images) if (image.attachment) content.push({
						type: "image",
						attachment: image.attachment
					});
					return content;
				},
				presentationMeta: (_args, value) => presentation(value)
			},
			timeoutMs: 6e5,
			async execute(args, exec) {
				const request = normalizeGenerateRequest({
					...argsObject(args, [
						"modelId",
						"prompt",
						"params",
						"references",
						"confirmationToken"
					]),
					source: "chat"
				}, "chat");
				request.sessionId = exec.agent?.session?.id ?? exec.agent?.id;
				return canonical(await generator.generate(request, {
					session: exec.agent?.session,
					signal: exec.signal
				}));
			}
		},
		{
			name: "image_studio_gallery",
			description: "Search the persistent Image Studio gallery and return reusable gallery ids, media URLs, prompts, models, and image metadata. This reads only the unified gallery; it does not accept filesystem paths.",
			parameters: {
				type: "object",
				properties: {
					query: {
						type: "string",
						description: "Optional case-insensitive prompt/model/provider/filename search."
					},
					modelId: { type: "string" },
					source: {
						type: "string",
						enum: [
							"chat",
							"studio",
							"import"
						]
					},
					limit: {
						type: "integer",
						description: "Maximum results, from 1 to 100 (default 50)."
					}
				},
				additionalProperties: false
			},
			output: {
				schema: {
					type: "object",
					properties: {
						images: {
							type: "array",
							items: openObject
						},
						total: { type: "integer" }
					},
					required: ["images", "total"],
					additionalProperties: false
				},
				render: (_args, value) => text(isRecord$1(value) && Array.isArray(value.images) ? galleryLines(value.images) : value)
			},
			async execute(args) {
				const value = argsObject(args, [
					"query",
					"modelId",
					"source",
					"limit"
				]);
				if (value.query !== void 0) invariant(typeof value.query === "string" && value.query.length <= 1e3, "INVALID_ARGS", "query must be a string of at most 1000 characters.");
				if (value.modelId !== void 0) invariant(typeof value.modelId === "string" && value.modelId.length > 0, "INVALID_ARGS", "modelId must be non-empty.");
				if (value.source !== void 0) invariant([
					"chat",
					"studio",
					"import"
				].includes(String(value.source)), "INVALID_ARGS", "Invalid gallery source.");
				if (value.limit !== void 0) invariant(Number.isSafeInteger(value.limit) && value.limit >= 1 && value.limit <= 100, "INVALID_ARGS", "limit must be an integer from 1 to 100.");
				const page = store.queryGallery({
					query: value.query,
					modelId: value.modelId,
					source: value.source,
					limit: value.limit ?? 50
				});
				return {
					images: page.images,
					total: page.total
				};
			}
		}
	];
}
function registerTools(ctx, store, generator) {
	const disposers = createTools(store, generator).map((tool) => ctx.tools.register(tool));
	return () => {
		for (const dispose of disposers.reverse()) try {
			dispose();
		} catch {}
	};
}

//#endregion
//#region src/host/index.ts
const name = "dsh-image-studio";
const inject = [
	"tools",
	"webServer",
	"attachments"
];
function defaultDataRoot() {
	const home = process.env.DSH_HOME?.trim();
	return path.join(home ? path.resolve(home) : path.join(os.homedir(), ".dsh"), "image-studio");
}
async function createImageStudio(ctx, options = {}) {
	const store = new Store({
		dataRoot: options.dataRoot ?? defaultDataRoot(),
		maxImageBytes: options.maxImageBytes
	});
	await store.init();
	const promptLibrary = await loadPromptLibrary({
		...options.promptLibraryDirectory === void 0 ? {} : { directory: options.promptLibraryDirectory },
		presetsFile: path.join(store.dataRoot, "prompt-presets.json")
	});
	const generator = new ImageGenerator(store, ctx.attachments, {
		maxImageBytes: options.maxImageBytes,
		fetchImpl: options.fetchImpl,
		confirmations: new ConfirmationLedger()
	});
	let disposeRoutes;
	let disposeTools;
	try {
		disposeRoutes = registerHttpRoutes(ctx, store, generator, options.connection, promptLibrary);
		disposeTools = registerTools(ctx, store, generator);
	} catch (error) {
		disposeTools?.();
		disposeRoutes?.();
		throw error;
	}
	let disposed = false;
	return {
		store,
		generator,
		promptLibrary,
		dispose() {
			if (disposed) return;
			disposed = true;
			disposeTools?.();
			disposeRoutes?.();
		}
	};
}
async function apply(ctx) {
	const connection = () => readConnection(ctx);
	return (await createImageStudio(ctx, { connection })).dispose;
}
/** Read DSH's Connection service from the live Cordis context, when this Host provides it. */
function readConnection(ctx) {
	const read = ctx.get;
	if (typeof read !== "function") return void 0;
	const service = read.call(ctx, "connection");
	return typeof service?.requestRejection === "function" ? service : void 0;
}

//#endregion
export { API_PREFIX, CONFIRMATION_TTL_MS, ConfirmationLedger, GALLERY_DEFAULT_LIMIT, GALLERY_MAX_LIMIT, ImageGenerator, MAX_HTTP_BODY_BYTES, MAX_IMAGE_BYTES, MAX_IMAGE_REDIRECTS, MAX_RESPONSE_BYTES, PROMPT_LIBRARY_BASE_FILE, PROMPT_LIBRARY_DEFAULT_LIMIT, PROMPT_LIBRARY_MAX_LIMIT, PROMPT_LIBRARY_MAX_PRESETS, PROMPT_LIBRARY_PRESETS_FILE, PROMPT_LIBRARY_PRESET_NAME_MAX, PROMPT_LIBRARY_PRESET_TEXT_MAX, PROMPT_LIBRARY_SNAPSHOT_DIRECTORY, PromptLibrary, STATE_MAX_GALLERY_LIMIT, Store, StudioError, apply, applyApiFields, assertPublicDownloadTarget, createHttpHandler, createImageStudio, createPinnedLookup, createTools, decodeBase64, decodeDataUrl, defaultDataRoot, deriveSessionImages, detectImage, extractMarkdownImageUrls, flattenQuery, inject, isPrivateAddress, loadPromptLibrary, mergePromptLibraryFiles, name, normalizeGenerateRequest, normalizeModel, normalizeProvider, publicError, readSessionImages, registerHttpRoutes, registerTools, renderTemplate, renderTemplateString, requestFingerprint, requestImageHop, resolvePromptLibraryDirectory, resolveValidatedAddresses, resolvedReferenceFingerprint, sanitizeDiagnostic, validateParams };