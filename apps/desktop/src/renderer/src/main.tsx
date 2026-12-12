import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import "./agent-panel.css";
import { App } from "./App";
import { SiteInfoPanel, OmniboxSuggestions } from "./AddressBar";
import { StatusBubble } from "./StatusBubble";
import { productPlugins } from "./product-plugins";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
const siteInfo = window.piBrowserSiteInfo;
const omniboxPopup = window.piBrowserOmniboxPopup;
const statusBubble = window.piBrowserStatusBubble;
const params = new URLSearchParams(window.location.search);
// The status bubble is painted over the page, so its view must stay transparent wherever the bubble is not.
if (statusBubble) document.body.classList.add("status-bubble-view");
createRoot(root).render(
  <StrictMode>
    {siteInfo ? <SiteInfoPanel host={params.get("host") ?? ""} secure={params.get("secure") === "true"} onClose={siteInfo.close} />
      : omniboxPopup ? <OmniboxSuggestions />
      : statusBubble ? <StatusBubble />
      : <App productPlugins={productPlugins} />}
  </StrictMode>,
);
