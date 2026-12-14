import "@rabbit-ears/web-ui/viewer.css";
import "@rabbit-ears/web-ui/artwork.css";
import "@rabbit-ears/web-ui/music.css";
import "@rabbit-ears/web-ui/youtube.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@rabbit-ears/web-ui";
import { App } from "./app";
import { fromLegacyHash } from "./legacy-hash";

listen();

// One typed or followed while the app is open loads where it now is.
addEventListener("hashchange", () => {
  const to = fromLegacyHash(location.hash);
  if (to) location.replace(to.path);
});

// Addresses from before path routing, as old bookmarks and emails hold, open where they now are.
const moved = fromLegacyHash(location.hash);
if (moved?.admin) location.replace(moved.path);
else {
  if (moved) history.replaceState(null, "", moved.path);
  createRoot(document.getElementById("app")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
