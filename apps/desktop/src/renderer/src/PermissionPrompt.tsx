import { useEffect, useState } from "react";
import type { PermissionDecision, PermissionRequest } from "../../shared/ipc";

// Permission prompt (matrix E4): Chromium asks through the main process, the dialog lives here.
// media/geolocation get Chrome's three-button group; notifications get Allow / Don't allow.
export function PermissionPrompt({ railWidth }: { railWidth: number }) {
  const [request, setRequest] = useState<PermissionRequest | null>(null);

  useEffect(() => {
    return window.oab.permissions.onRequest(setRequest);
  }, []);

  if (!request) return null;

  const answer = (decision: PermissionDecision) => {
    void window.oab.permissions.respond(request.id, decision);
    setRequest(null);
  };

  const twoButtons = request.kind === "notifications";

  return (
    <div className="permission-pop" style={{ left: railWidth + 12 }} role="alertdialog" aria-label="权限请求">
      <strong>{request.origin}</strong>
      <p>想要使用{request.label}</p>
      <div className="permission-actions">
        {twoButtons ? (
          <>
            <button className="nav" onClick={() => answer("allow-once")}>允许</button>
            <button className="nav" onClick={() => answer("deny")}>不允许</button>
          </>
        ) : (
          <>
            <button className="nav" onClick={() => answer("allow-once")}>仅本次允许</button>
            <button className="nav" onClick={() => answer("allow-always")}>每次访问都允许</button>
            <button className="nav" onClick={() => answer("deny")}>不允许</button>
          </>
        )}
      </div>
    </div>
  );
}
