/**
 * 拉取 GitHub 公开仓库，生成 src/constants/github-projects.json 供项目页使用。
 *
 * 规则（用户约定）：
 * - 排除 fork
 * - 没有星标的仓库默认不显示（除非在 OVERRIDES 里 pin）
 * - OVERRIDES 可以为单个仓库起别名、改描述、固定状态/排序，或设置 hidden 藏起来
 *
 * 构建时运行（见 package.json build 链）。任何失败都不会中断构建，
 * 只会保留上一次生成的 JSON（失败信息打到 stderr）。
 *
 * 认证：本地可不填；GitHub Actions 里注入 GITHUB_TOKEN 提升限额。
 */
import fs from "node:fs/promises";

const OUTPUT_FILE = "src/constants/github-projects.json";
const GITHUB_USER = process.env.GITHUB_USER?.trim() || "xiaoancute";
// pushed_at 距今多少天内视为「开发中」
const DEVELOPING_DAYS = 120;

interface Override {
	hidden?: boolean;
	pin?: boolean;
	title?: string;
	description?: string;
	status?: string;
	order?: number;
	tags?: string[];
}

// 手动微调：key 为仓库名（不区分大小写）
const OVERRIDES: Record<string, Override> = {
	// example: "my-repo": { pin: true, title: "更好的名字" },
};

interface GithubRepo {
	name: string;
	description: string | null;
	html_url: string;
	homepage: string | null;
	fork: boolean;
	archived: boolean;
	created_at: string;
	pushed_at: string;
	stargazers_count: number;
	topics?: string[];
}

interface ProjectEntry {
	id: string;
	title: string;
	description: string;
	image: string;
	basePath: string;
	tags: string[];
	published: string;
	link: { label: string; icon: string; value: string }[];
	status: string;
	stars: number;
	externalUrl: string;
}

async function fetchRepos(): Promise<GithubRepo[]> {
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
	};
	const token = process.env.GITHUB_TOKEN?.trim();
	if (token) headers.Authorization = `Bearer ${token}`;

	const repos: GithubRepo[] = [];
	for (let page = 1; page <= 3; page++) {
		const url = `https://api.github.com/users/${encodeURIComponent(GITHUB_USER)}/repos?per_page=100&sort=pushed&page=${page}`;
		const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
		if (!response.ok) {
			throw new Error(`GitHub API ${response.status}`);
		}
		const batch = (await response.json()) as GithubRepo[];
		repos.push(...batch);
		if (batch.length < 100) break;
	}
	return repos;
}

function deriveStatus(repo: GithubRepo): string {
	if (repo.archived) return "archived";
	const pushed = new Date(repo.pushed_at).getTime();
	const days = (Date.now() - pushed) / 86400000;
	return days <= DEVELOPING_DAYS ? "developing" : "published";
}

async function main() {
	const repos = await fetchRepos();

	const entries: ProjectEntry[] = repos
		.filter((repo) => !repo.fork)
		.filter((repo) => {
			const override = OVERRIDES[repo.name.toLowerCase()];
			if (override?.hidden) return false;
			return repo.stargazers_count > 0 || override?.pin;
		})
		.map((repo) => {
			const override = OVERRIDES[repo.name.toLowerCase()] || {};
			const link: ProjectEntry["link"] = [
				{ label: "GitHub", icon: "fa7-brands:github", value: repo.html_url },
			];
			if (repo.homepage) {
				link.push({ label: "主页", icon: "mdi:web", value: repo.homepage });
			}
			return {
				id: repo.name,
				title: override.title || repo.name,
				description: override.description || repo.description || "",
				image: "",
				basePath: "",
				tags: override.tags || (repo.topics || []).slice(0, 4),
				published: repo.created_at.slice(0, 10),
				link,
				status: override.status || deriveStatus(repo),
				stars: repo.stargazers_count,
				externalUrl: repo.html_url,
			};
		});

	entries.sort((a, b) => {
		const orderA = OVERRIDES[a.id.toLowerCase()]?.order;
		const orderB = OVERRIDES[b.id.toLowerCase()]?.order;
		if (orderA !== undefined || orderB !== undefined) {
			return (orderA ?? Number.MAX_SAFE_INTEGER) - (orderB ?? Number.MAX_SAFE_INTEGER);
		}
		return b.stars - a.stars || a.id.localeCompare(b.id);
	});

	await fs.writeFile(OUTPUT_FILE, JSON.stringify(entries, null, "\t"), "utf-8");
	console.log(`[fetch-github-projects] wrote ${entries.length} repos to ${OUTPUT_FILE}`);
}

main().catch((error) => {
	console.warn(`[fetch-github-projects] skipped: ${error}`);
	// 不让构建失败：保留上一次生成的 JSON
});
