import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";

const target = document.getElementById("app");
if (target === null) throw new Error("画面を差し込む #app が index.html にありません");

const app = mount(App, { target });

export default app;
