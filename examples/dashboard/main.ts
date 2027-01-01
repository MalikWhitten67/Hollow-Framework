import { createWindow } from "@vaderjs/hollow";
import { DashboardApp } from "./app";

const win = await createWindow(() => DashboardApp(), {
  title: "Pulse Dashboard",
  width: 980,
  height: 800,
  padding: 0,
});

await win.run();
