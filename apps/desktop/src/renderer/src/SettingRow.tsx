import type { ReactNode } from "react";

// One settings row: label + description on the left, control on the right (stacked rows put the
// control under the copy). Shared by the settings page and the model/provider section.
export function SettingRow({ id, title, description, badge, stacked = false, children }: {
  id: string;
  title: string;
  description?: ReactNode;
  badge?: ReactNode;
  stacked?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`setting-row${stacked ? " stacked" : ""}`} data-setting-row={id}>
      <div className="setting-copy">
        <div className="setting-label-line">
          <label id={`${id}-label`} htmlFor={id}>{title}</label>
          {badge}
        </div>
        {description ? <p id={`${id}-description`} className="setting-description">{description}</p> : null}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
