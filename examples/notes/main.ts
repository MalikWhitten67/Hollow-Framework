import { createWindow } from "@vaderjs/hollow";
import { NotesApp } from "./app";

const win = await createWindow(() => NotesApp(), {
  title: "Notes",
  width: 900,
  height: 640,
  padding: 0,
});

await win.run();
