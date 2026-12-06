import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import "./agent-panel.css";
import { App } from "./App";
import { SiteInfoPanel, OmniboxSuggestions } from "./AddressBar";
import { productPlugins } from "./product-plugins";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
const siteInfo = window.oabSiteInfo;
const omniboxPopup = window.oabOmniboxPopup;
const params = new URLSearchParams(window.location.search);
createRoot(root).render(
  <StrictMode>
    {siteInfo ? <SiteInfoPanel host={params.get("host") ?? ""} secure={params.get("secure") === "true"} onClose={siteInfo.close} />
      : omniboxPopup ? <OmniboxSuggestions />
      : <App productPlugins={productPlugins} />}
  </StrictMode>,
);
