import { createApp } from "vue";
import { createI18n } from "vue-i18n";
import zh from "../../locales/zh-CN.json";
import en from "../../locales/en-US.json";
import App from "./App.vue";
import "element-plus/dist/index.css";
const i18n = createI18n({
  legacy: false,
  locale: "zh-CN",
  fallbackLocale: "en-US",
  messages: { "zh-CN": zh, "en-US": en },
});
createApp(App).use(i18n).mount("#app");
