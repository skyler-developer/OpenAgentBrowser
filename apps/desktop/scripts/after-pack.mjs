// 没有 Apple Developer 证书时，Electron 的 Mach-O 已自带签名，但打包改动了 bundle 内容，
// 需要在生成 DMG 之前做一次 ad-hoc 签名，Apple Silicon 才会加载这个 .app。
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export default async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  console.log(`ad-hoc signed ${app}`);
}
