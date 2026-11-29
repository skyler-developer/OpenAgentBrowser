// Error page (matrix E6): a small self-contained page for failed main-frame navigations.
// Chrome's wording is matched where it exists (ERR_NAME_NOT_RESOLVED etc. variants); the retry
// control is a plain link so no IPC from the error page is needed.

const NET_ERRORS: Record<number, { title: string; detail: string }> = {
  [-105]: { title: "找不到服务器地址", detail: "无法解析这个网站的域名。" },
  [-106]: { title: "无法访问此网站", detail: "网络连接已断开。" },
  [-102]: { title: "无法连接到服务器", detail: "服务器拒绝了连接。" },
  [-118]: { title: "连接超时", detail: "服务器响应时间过长。" },
  [-202]: { title: "证书无效", detail: "此网站的安全证书无效，无法建立连接。" },
};

/** The error page as a data: URL, with the failed URL shown and clickable to retry. */
export function buildErrorPage(errorCode: number, errorDescription: string, failedUrl: string): string {
  const info = NET_ERRORS[errorCode] ?? { title: "无法加载此页面", detail: errorDescription || `错误 ${errorCode}` };
  const escapedTitle = escapeHtml(info.title);
  const escapedDetail = escapeHtml(info.detail);
  const escapedUrl = escapeHtml(failedUrl);
  const retryHref = escapeHtml(failedUrl);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapedTitle}</title>
<style>
  html,body{height:100%;margin:0}
  body{font-family:-apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;
       background:#fff;color:#202124}
  @media (prefers-color-scheme: dark){body{background:#202124;color:#e8eaed}}
  main{max-width:520px;padding:24px}
  h1{font-size:22px;margin:0 0 12px}
  p{line-height:1.6;margin:0 0 10px;color:inherit;opacity:.75}
  code{font-family:ui-monospace,monospace;font-size:12px;word-break:break-all;opacity:.7}
  a{display:inline-block;margin-top:16px;padding:8px 16px;border-radius:6px;background:#1a73e8;color:#fff;
    text-decoration:none;font-size:13px}
</style></head><body><main>
  <h1>${escapedTitle}</h1>
  <p>${escapedDetail}</p>
  <p><code>${escapedUrl}</code></p>
  <a href="${retryHref}">重新加载</a>
</main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
