import "@rabbit-ears/web-ui/viewer.css";
import "@rabbit-ears/web-ui/artwork.css";
import "@rabbit-ears/web-ui/admin.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@rabbit-ears/web-ui";
import { App } from "./app";

listen();

createRoot(document.getElementById("app")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
