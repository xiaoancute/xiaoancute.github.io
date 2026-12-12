import fs from "node:fs/promises";
import path from "node:path";
import * as OpenCC from "opencc-js";
import { resolveSiteRoot } from "./site-root";

const siteRoot = resolveSiteRoot();
const OUT_DIR = path.join(siteRoot, "zh-tw");
// twp = 台湾正体（含词汇转换：搜索→搜尋、信息→資訊、服务器→伺服器…）
const baseConvert = OpenCC.Converter({ from: "cn", to: "twp" });

// OpenCC 词表没覆盖、但台湾不这么说的词，手工兜底
const FIXUPS = [
	["構建平臺", "建置平台"],
	["構建", "建置"],
	["賬號", "帳號"],
	["郵箱", "信箱"],
	["站點", "網站"],
	["打印", "列印"],
	["文件", "檔案"],
	["配置檔案", "設定檔"],
	["配置文件", "設定檔"],
	["配置檔", "設定檔"],
	["客戶端", "用戶端"],
	["程序", "程式"],
	["質量", "品質"],
];

function convert(text) {
	let out = baseConvert(text);
	for (const pair of FIXUPS) out = out.split(pair[0]).join(pair[1]);
	return out;
}

const SKIP_DIRS = new Set(["zh-tw", "pagefind", "_astro", "assets", "api"]);
const KEEP_PREFIX = ["/assets", "/_astro", "/pagefind", "/favicon", "/rss", "/atom", "/sitemap", "/zh-tw"];

async function walk(dir, base) {
	if (base === undefined) base = "";
	const entries = await fs.readdir(dir, { withFileTypes: true });
	const out = [];
	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name)) continue;
			const next = base + entry.name + "/";
			out.push(...(await walk(path.join(dir, entry.name), next)));
		} else if (entry.name === "index.html" || entry.name === "404.html") {
			out.push({
				file: path.join(dir, entry.name),
				rel: base + (entry.name === "index.html" ? "" : entry.name),
			});
		}
	}
	return out;
}

// 把不可转换的块整体抽出来，避免 <script>/<pre> 里的嵌套把状态搞乱
function convertHtml(html) {
	const guarded = [];
	const masked = html.replace(
		/<(script|style|pre|code)\b[\s\S]*?<\/\1>/gi,
		function (block) {
			guarded.push(block);
			return "\uE000" + (guarded.length - 1) + "\uE001";
		},
	);

	const tokens = masked.split(/(<[^>]+>)/g);
	const converted = tokens
		.map(function (token) {
			if (token.startsWith("<")) {
				return token.replace(
					/\b(title|alt|placeholder|aria-label)="([^"]*)"/g,
					function (m, attr, value) {
						if (/^https?:|^\//.test(value)) return m;
						return " " + attr + "=\"" + convert(value) + "\"";
					},
				);
			}
			if (!token.trim()) return token;
			return convert(token);
		})
		.join("");

	return converted.replace(/\uE000(\d+)\uE001/g, function (_m, index) {
		return guarded[Number(index)] || "";
	});
}

function rewriteLinks(html) {
	return html.replace(/(href|src|action)="(\/[^"]*)"/g, function (m, attr, url) {
		for (const p of KEEP_PREFIX) {
			if (url === p || url.startsWith(p + "/") || url.startsWith(p + "?")) return m;
		}
		if (url === "/") return " " + attr + "=\"/zh-tw/\"";
		return " " + attr + "=\"/zh-tw" + url + "\"";
	});
}

async function main() {
	const pages = await walk(siteRoot, undefined);
	let count = 0;
	for (const page of pages) {
		let html = await fs.readFile(page.file, "utf-8");
		html = convertHtml(html);
		html = rewriteLinks(html);
		html = html.replace(/<html([^>]*)lang="zh-CN"/i, "<html$1lang=\"zh-TW\"");
		html = html.replace(/<body([^>]*)>/i, "<body$1 data-pagefind-ignore>");
		const targetDir = path.join(OUT_DIR, page.rel);
		await fs.mkdir(targetDir, { recursive: true });
		await fs.writeFile(path.join(targetDir, "index.html"), html, "utf-8");
		count++;
	}
	console.log("[build-zh-tw] " + count + " pages -> dist/zh-tw/");
}

main().catch(function (error) {
	console.warn("[build-zh-tw] skipped: " + error);
	process.exitCode = 1;
});
