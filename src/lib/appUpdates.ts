import { gt, prerelease, valid } from "semver";
import { version as installedVersion } from "../../package.json";

export { installedVersion };
export const releaseRepository = import.meta.env.VITE_RELEASE_REPOSITORY || "trgcghai/hostdeck";
export const releasesUrl = `https://github.com/${releaseRepository}/releases`;

export async function latestUpdate(): Promise<string | null> {
  const response = await fetch(`https://api.github.com/repos/${releaseRepository}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`GitHub release lookup failed (${response.status})`);
  const release = await response.json();
  const version = typeof release.tag_name === "string" && valid(release.tag_name);
  if (!version || release.draft || release.prerelease || prerelease(version)) {
    throw new Error("Expected a stable release tag");
  }
  return gt(version, installedVersion) ? release.tag_name : null;
}
