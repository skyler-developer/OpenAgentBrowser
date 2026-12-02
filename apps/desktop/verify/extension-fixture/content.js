const marker = document.createElement("div");
marker.id = "mv3-content-script";
marker.textContent = `content-script:${location.pathname}`;
document.body.appendChild(marker);
