import { createWindow } from "../index";
import AtelierApp, { SHOP_STYLESHEET } from "./shop-app";

const win = await createWindow(() => AtelierApp(), {
  width: 1260,
  height: 800,
  padding: 0,
  stylesheets: [SHOP_STYLESHEET],
  scrollbar: {
    width: 10,
    minThumbHeight: 28,
    inset: 3,
    trackColor: "#eaeded",
    thumbColor: "#b8bec4",
    thumbHoverColor: "#879199",
  },
});

await win.run();
