<script setup>
import TrustEditor from "./TrustEditor.vue";
import RuleEditor from "./RuleEditor.vue";
import { ref, computed, watch, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { ElConfigProvider, ElMessage, ElPagination } from "element-plus";
import en from "element-plus/es/locale/lang/en";
import zh from "element-plus/es/locale/lang/zh-cn";
import { io } from "socket.io-client";
const { locale, t, te } = useI18n();
const cn = computed(() => locale.value === "zh-CN");
const u = (k) => t("ui." + k);
const label = (k) =>
  ["state", "status", "recovery", "custom", "survival"]
    .map((x) => x + "." + k)
    .find((teKey) => te(teKey))
    ? t(
        ["state", "status", "recovery", "custom", "survival"]
          .map((x) => x + "." + k)
          .find((x) => te(x)),
      )
    : k;
const number = (n) => Intl.NumberFormat(locale.value).format(n);
const date = (n) =>
  n
    ? new Intl.DateTimeFormat(locale.value, {
        dateStyle: "short",
        timeStyle: "medium",
        timeZone: "UTC",
      }).format(n) + " UTC"
    : "—";
const tabs = {
  overview: "nav.overview",
  inventory: "nav.inventory",
  containers: "nav.containers",
  tasks: "nav.tasks",
  orders: "ui.order",
  "custom-items/unknown": "custom.unknown",
  blockages: "recovery.title",
  survival: "survival.title",
  "trusted-players": "orders.trusted",
  settings: "nav.settings",
};
const tab = ref("overview"),
  status = ref({}),
  rows = ref([]),
  stock = ref({}),
  boxes = ref([]),
  query = ref(""),
  token = ref(""),
  active = ref(""),
  page = ref(1),
  total = ref(0),
  selected = ref(),
  preview = ref(),
  cart = ref([]),
  mode = ref("DYNAMIC"),
  fixedLabel = ref(""),
  points = ref({}),
  rules = ref("[]"),
  history = ref([]),
  trustOptions = ref(),
  playerQuery = ref(""),
  realtime = ref(true),
  secret = ref(""),
  edit = ref(null),
  error = ref(""),
  life = ref({}),
  role = ref(""),
  ruleRev = ref(null),
  sample = ref(null),
  categories = ref([]);
const filters = ref({ scope: "", operation: "", severity: "", breaker: "" });
const options = {
  scope: [
    "CONTAINER",
    "GLOBAL",
    "ZONE",
    "SLOT",
    "VARIANT",
    "ITEM_CONTAINER",
    "BASE_ITEM",
    "LOGICAL_ITEM",
    "TASK",
    "PATH",
  ],
  operation: [
    "OPEN",
    "READ",
    "MOVE",
    "WITHDRAW",
    "DEPOSIT",
    "TRANSFER",
    "SPLIT",
    "MERGE",
    "ALL",
  ],
  severity: ["4", "3", "2", "1", "0"],
  breaker: ["OPEN", "HALF_OPEN", "CLOSED"],
};
const incident = (key) =>
  te("incident." + key) ? t("incident." + key) : label(key);
function field(k, v) {
  if (k === "severity") return "L" + v;
  if (k === "target") return v;
  if (k === "operation" && v === "OPEN") return incident("openAction");
  if (k === "policy") return label(v);
  return incident(v);
}
const mapCells = computed(() => {
  const groups = new Map();
  const axis = (i) =>
    new Map(
      [...new Set(boxes.value.map((b) => b.at[i]))]
        .sort((a, b) => a - b)
        .map((v, k) => [v, k + 1]),
    );
  const x = axis(0),
    z = axis(2);
  for (const b of boxes.value) {
    const key = b.at[0] + "," + b.at[2];
    if (!groups.has(key))
      groups.set(key, {
        key,
        col: x.get(b.at[0]),
        row: z.get(b.at[2]),
        items: [],
      });
    groups.get(key).items.push(b);
  }
  return [...groups.values()];
});
const metrics = ["observed", "available", "reserved", "inTransit", "uncertain"];
const socket = io({ autoConnect: false });
let timer,
  seq = 0;
function refresh() {
  clearTimeout(timer);
  timer = setTimeout(load, 180);
}
socket.on("connect", () => {
  realtime.value = true;
  refresh();
});
socket.on("connect_error", () => {
  realtime.value = false;
});
socket.on("disconnect", (reason) => {
  realtime.value = false;
  if (reason === "io server disconnect" && active.value) {
    token.value = "";
    login();
  }
});
socket.on("order:ready", ({ box }) =>
  ElMessage.success(t("orders.ready", { box })),
);
socket.on("order:blocked", () => ElMessage.warning(label("REVIEW")));
socket.onAny(refresh);
async function api(path, body, method = "POST") {
  const identity = active.value;
  const headers = { "Accept-Language": locale.value };
  if (active.value) headers.Authorization = "Bearer " + active.value;
  if (body) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const r = await fetch("/api/v1/" + path, {
    headers,
    method: body ? method : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json();
  if (identity !== active.value) throw Error(u("failed"));
  if (r.status === 401 && active.value) {
    token.value = "";
    login();
  }
  if (!r.ok) throw Error(json.message || u("failed"));
  return json;
}
function login() {
  status.value = {};
  selected.value = preview.value = null;
  rows.value = [];
  cart.value = [];
  history.value = [];
  life.value = points.value = {};
  rules.value = "[]";
  sample.value = ruleRev.value = null;
  total.value = 0;
  edit.value = null;
  playerQuery.value = "";
  trustOptions.value = null;
  active.value = token.value;
  token.value = "";
  secret.value = "";
  socket.disconnect();
  socket.auth = { token: active.value };
  socket.connect();
  load();
}
function choose(lang) {
  locale.value = lang;
  try {
    localStorage.setItem("storagebot.locale", lang);
  } catch {}
}
function title() {
  document.documentElement.lang = locale.value;
  document.title = t(tabs[tab.value]) + " · StorageBot";
}
watch(locale, title);
async function details(x) {
  try {
    const k = tab.value;
    const result = ["containers", "blockages", "tasks"].includes(tab.value)
      ? (await api(tab.value + "/" + x.id)).data
      : x;
    if (k === tab.value) selected.value = result;
  } catch (e) {
    ElMessage.error(e.message);
  }
}
function player(p = {}) {
  secret.value = "";
  selected.value = null;
  edit.value = p;
}
function save(body) {
  action(
    "trusted-players" + (edit.value.id ? "/" + edit.value.id : ""),
    body,
    edit.value.id ? "PATCH" : "POST",
  );
}
async function load() {
  const gen = ++seq,
    k = tab.value;
  try {
    const a = (await api("status")).data;
    if (gen !== seq) return;
    status.value = a;
    if (k === "orders" && !a.orderWeb) {
      rows.value = [];
      total.value = 0;
      points.value = {};
      preview.value = null;
    } else if (k === "overview") {
      const overview = (await api("overview")).data;
      if (gen !== seq) return;
      stock.value = overview.totals;
      boxes.value = overview.boxes;
    } else if (k === "survival") {
      const [vitals, deaths] = await Promise.all([
        api(k),
        api(k + "/deaths?limit=30&page=" + page.value),
      ]);
      if (gen !== seq) return;
      life.value = vitals.data;
      rows.value = deaths.data;
      total.value = deaths.total;
    } else if (k !== "settings") {
      const r = await api(
        k +
          "?expand=variant&page=" +
          page.value +
          "&limit=30&q=" +
          encodeURIComponent(
            k === "trusted-players" ? playerQuery.value : query.value,
          ) +
          (k === "blockages" ? "&" + new URLSearchParams(filters.value) : "") +
          (k === "containers" && role.value ? "&role=" + role.value : ""),
      );
      if (gen !== seq) return;
      rows.value = r.data;
      total.value = r.total;
      if ((k === "tasks" || k === "blockages") && selected.value?.id) {
        const id = selected.value.id;
        const detail = (await api(k + "/" + id)).data;
        if (gen !== seq) return;
        if (selected.value?.id === id) selected.value = detail;
      }
      if (k === "trusted-players" && !trustOptions.value) {
        const options = await api("trusted-players/options");
        if (gen !== seq) return;
        trustOptions.value = options.data;
      }
      if (k === "orders" && selected.value?.id) {
        const id = selected.value.id;
        const updated =
          r.data.find((x) => x.id === id) ?? (await api("orders/" + id)).data;
        if (gen !== seq) return;
        if (selected.value?.id === id) selected.value = updated;
      }
      if (k === "orders") {
        const pointsResult = await api("delivery-points");
        if (gen !== seq) return;
        points.value = pointsResult.data;
        if (!points.value.modes.includes(mode.value))
          mode.value = points.value.modes[0];
        if (!points.value.fixedLabels.includes(fixedLabel.value))
          fixedLabel.value = points.value.fixedLabels[0];
      }
      if (k === "custom-items/unknown" && ruleRev.value === null) {
        await reloadRules(gen);
      }
    }
    if (gen === seq) error.value = "";
  } catch (e) {
    if (gen === seq) {
      error.value = e.message;
      rows.value = [];
    }
  }
}
async function reloadRules(gen) {
  const r = (await api("custom-items/rules")).data;
  if (
    tab.value !== "custom-items/unknown" ||
    (gen !== undefined && gen !== seq)
  )
    return;
  categories.value = r.categories;
  rules.value = JSON.stringify(r.items, null, 2);
  ruleRev.value = r.ruleRevision;
  history.value = r.history;
}
watch(tab, () => {
  rows.value = [];
  error.value = "";
  selected.value = preview.value = null;
  page.value = 1;
  secret.value = "";
  edit.value = null;
  sample.value = ruleRev.value = null;
  total.value = 0;
  title();
  load();
});
watch([mode, fixedLabel, cart, rules], () => (preview.value = null), {
  deep: true,
});
watch(
  filters,
  () => {
    page.value = 1;
    selected.value = null;
    load();
  },
  { deep: true },
);
watch([query, playerQuery], () => {
  page.value = 1;
  refresh();
});
onMounted(async () => {
  let pref;
  try {
    pref = localStorage.getItem("storagebot.locale");
  } catch {}
  const browser = navigator.languages.find((x) => /^(zh|en)\b/i.test(x));
  const fallback = (await api("status")).data.defaultLocale;
  locale.value = ["en-US", "zh-CN"].includes(pref)
    ? pref
    : browser
      ? browser.startsWith("en")
        ? "en-US"
        : "zh-CN"
      : fallback;
  title();
  edit.value = null;
  playerQuery.value = "";
  trustOptions.value = null;
  socket.connect();
  load();
  setInterval(load, 15000);
});
const item = (x) => x.names?.[cn.value ? 3 : 4] ?? x.baseId;
async function action(path, b = {}, method = "POST") {
  try {
    if (
      !/preview$/.test(path) &&
      !b.dryRun &&
      !confirm(u("confirm") + " · " + path + " · " + status.value.warehouseId)
    )
      return;
    if (path === "control/arm" && status.value.resumeDeathOption)
      b.resumeAfterVerifiedDeath = confirm(t("survival.resumeDeath"));
    const k = tab.value;
    const submitted = rules.value;
    const r = (await api(path, b, method)).data;
    if (path === "custom-items/preview" && submitted !== rules.value) return;
    if (tab.value !== k) return;
    if (path.endsWith("preview") || b.dryRun) preview.value = r;
    else {
      preview.value = null;
      ElMessage.success(u("done"));
      selected.value =
        r?.token || k === "blockages" || path === "custom-items/apply"
          ? null
          : r;
      if (k === "trusted-players") {
        selected.value = null;
        edit.value = null;
        secret.value = r?.token ?? "";
      }
      if (path === "orders") cart.value = [];
      if (path === "custom-items/apply") await reloadRules();
    }
    load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}
function newRule(entry) {
  try {
    const items = JSON.parse(rules.value);
    if (
      items.some(
        (x) =>
          x.id === entry.id || x.rules.some((r) => r.id === entry.rules[0].id),
      )
    )
      throw Error();
    items.push(entry);
    rules.value = JSON.stringify(items, null, 2);
    sample.value = null;
    ElMessage.success(t("editor.added"));
  } catch {
    ElMessage.error(t("editor.invalid"));
  }
}
function publish() {
  try {
    action("custom-items/preview", {
      items: JSON.parse(rules.value),
      expectedRuleRevision: ruleRev.value,
    });
  } catch {
    ElMessage.error(u("failed"));
  }
}
function add(x) {
  if (!cart.value.some((a) => a.variantId === x.variantId))
    cart.value.push({ ...x, count: 1 });
}
function order(create) {
  const b = {
    mode: mode.value,
    items: cart.value.map((x) => ({ variantId: x.variantId, count: x.count })),
  };
  if (mode.value === "FIXED") b.fixedLabel = fixedLabel.value;
  if (create) b.previewId = preview.value.previewId;
  action(create ? "orders" : "orders/preview", b);
}
const cols = computed(
  () =>
    ({
      containers: [
        "label",
        "role",
        "zone",
        "used",
        "capacity",
        "state",
        "version",
      ],
      tasks: ["kind", "status", "phase", "planned", "taken", "deposited"],
      orders: ["target", "mode", "status", "version"],
      blockages: [
        "severity",
        "target",
        "operation",
        "reason_code",
        "breaker",
        "policy",
        "due_ms",
      ],
      survival: [
        "epoch",
        "phase",
        "outcome",
        "quantity",
        "cargoSlot",
        "missing",
        "reason",
        "died_ms",
      ],
      "trusted-players": ["player_uuid", "enabled", "version", "expires_ms"],
    })[tab.value] || [],
);
const headers = {
  kind: "type",
  status: "state",
  phase: "progress",
  target: "output",
  reason_code: "reason",
  due_ms: "next",
  died_ms: "last",
  expires_ms: "expires",
  player_uuid: "id",
};
</script>
<template>
  <el-config-provider :locale="cn ? zh : en">
    <header>
      <strong><b>▤</b> StorageBot</strong
      ><em>{{ status.mode === "sim" ? u("simulation") : status.mode }}</em
      ><span class="spacer"></span
      ><select
        :aria-label="u('language')"
        :value="locale"
        @change="choose($event.target.value)"
      >
        <option value="zh-CN">简体中文</option>
        <option value="en-US">English</option></select
      ><input
        v-model="token"
        type="password"
        autocomplete="off"
        :placeholder="u('login')"
        @keyup.enter="login"
      /><button @click="login">{{ u("enter") }}</button>
    </header>
    <div class="layout">
      <nav>
        <button
          v-for="(name, key) in tabs"
          :key="key"
          :class="{ current: tab === key }"
          @click="tab = key"
        >
          {{ t(name) }}
          {{ key === "orders" && cart.length ? "(" + cart.length + ")" : "" }}
        </button>
      </nav>
      <main>
        <section class="bar">
          <h1>{{ t(tabs[tab]) }}</h1>
          <span class="spacer"></span>{{ date(status.observedAt)
          }}<button @click="load">{{ u("refresh") }}</button>
        </section>
        <p
          v-if="
            !status.connected ||
            status.coverage?.verified !== status.coverage?.total
          "
          class="warn"
        >
          {{ u("offline") }}
        </p>
        <p v-if="!realtime" role="status" class="warn">
          {{ t("trust.offline") }}
        </p>
        <p v-if="error" class="warn">{{ error }}</p>
        <template v-if="tab === 'overview'">
          <div class="tiles">
            <article v-for="k in metrics" :key="k">
              {{ t("inventory." + k)
              }}<strong>{{ number(stock[k] ?? 0) }}</strong>
            </article>
          </div>
          <section class="bar">
            <h2>{{ u("map") }}</h2>
            <span class="spacer"></span>{{ u("coverage") }}
            {{ status.coverage?.verified }} / {{ status.coverage?.total }}
          </section>
          <div class="map">
            <div
              v-for="cell in mapCells"
              :key="cell.key"
              :style="{ gridColumn: cell.col, gridRow: cell.row }"
            >
              <button
                v-for="a in cell.items"
                :key="a.id"
                @click="selected = a"
                :class="{ stale: a.state !== 'SYNCED' }"
              >
                {{ a.label
                }}<small>{{ label(a.role) }} · {{ label(a.state) }}</small
                ><small>{{ a.at.join(", ") }}</small>
              </button>
            </div>
          </div>
          <p>
            {{ u("health") }} · {{ label(status.health) }}　{{
              status.armed ? u("enabled") : u("disabled")
            }}　{{ t("recovery.title") }} {{ status.blocked }}　{{
              status.latch
            }}
          </p>
        </template>
        <template v-if="tab === 'inventory' || tab === 'custom-items/unknown'">
          <input class="search" v-model="query" :placeholder="u('search')" />
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  <th>{{ u("item") }}</th>
                  <th v-for="k in metrics" :key="k">
                    {{ t("inventory." + k) }}
                  </th>
                  <th>{{ u("policy") }}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="x in rows" :key="x.variantId">
                  <td>
                    <button @click="selected = x">{{ item(x) }}</button><small
                      >{{ x.baseId }} · {{ x.variantId.slice(0, 8) }}</small
                    >
                  </td>
                  <td v-for="k in metrics" :key="k">{{ number(x[k]) }}</td>
                  <td>{{ label(x.recognition) }} · {{ label(x.policy) }}</td>
                  <td>
                    <button
                      v-if="
                        tab === 'custom-items/unknown' &&
                        ruleRev !== null &&
                        Object.keys(x.safe || {}).length
                      "
                      @click="
                        sample = x;
                        preview = null;
                      "
                    >
                      {{ t("editor.create") }}</button><small
                      v-else-if="tab === 'custom-items/unknown'"
                      >{{ t("editor.unavailable") }}</small
                    ><button v-if="x.available" @click="add(x)">
                      {{ u("add") }}
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
        <p class="warn" v-if="tab === 'orders' && !status.orderWeb">
          {{ t("errors.CHANNEL_DISABLED") }}
        </p>
        <template v-if="tab === 'orders' && status.orderWeb">
          <p class="warn">{{ u("risk") }}</p>
          <section v-for="x in cart" :key="x.variantId" class="bar">
            {{ item(x) }} · {{ x.variantId.slice(0, 8) }}
            <input
              type="number"
              min="1"
              :max="x.available"
              v-model.number="x.count"
            /><button @click="cart.splice(cart.indexOf(x), 1)">
              {{ u("remove") }}
            </button>
          </section>
          <section class="bar">
            <select v-model="mode">
              <option v-for="m in points.modes" :value="m">
                {{ t("orders." + m.toLowerCase()) }}
              </option></select
            ><select v-if="mode === 'FIXED'" v-model="fixedLabel">
              <option v-for="x in points.fixedLabels">{{ x }}</option></select
            ><button @click="order(false)">{{ u("preview") }}</button
            ><button
              class="primary"
              v-if="preview?.previewId"
              :disabled="!status.armed"
              @click="order(true)"
            >
              {{ t("orders.create") }}
            </button>
          </section></template
        >
        <template v-if="tab === 'survival'"
          ><div class="tiles">
            <article v-for="k in ['health', 'food', 'reserve', 'source']">
              {{ t("survival." + k)
              }}<strong
                >{{
                  {
                    health: life.hp,
                    food: life.food,
                    reserve: life.reserve,
                    source: life.source,
                  }[k] ?? "—"
                }}{{ k === "food" ? " / 20" : "" }}</strong
              >
            </article>
          </div>
          <p>
            {{ t("survival.warehouse") }} · {{ life.warehouse?.enabled }}　{{
              t("survival.minimum")
            }}
            {{ life.warehouse?.minRemainingPerFood }}　{{ u("used") }}
            {{ life.consumed }}
          </p>
          <p>
            {{ t("survival.allowedFoods") }} ·
            {{ life.warehouse?.allowedFoods.join(", ") }}
          </p>
          <p>
            {{ label(life.block) }} {{ label(life.phase) }}
            {{ date(life.observedAt) }}
          </p>
          <p v-if="life.last">
            {{ t("survival.resupply") }} · {{ label(life.last.source) }} ×
            {{ life.last.qty }} · {{ date(life.last.at) }}
          </p>
          <button @click="action('survival/recheck', { epoch: life.epoch })">
            {{ t("recovery.recheck") }}</button><button
            @click="action('survival/authorize-food', { epoch: life.epoch })"
          >
            {{ u("foodOnly") }}
          </button></template
        >
        <section
          v-if="tab === 'trusted-players' && status.canScan && trustOptions"
          class="bar"
        >
          <input
            class="search"
            v-model="playerQuery"
            maxlength="36"
            :placeholder="t('trust.search')"
          />
          <button class="primary" @click="player()">
            {{ t("trust.create") }}
          </button>
          <p v-if="secret" class="warn" role="status">
            {{ u("notice") }} <code>{{ secret }}</code>
            <button @click="secret = ''">{{ t("trust.hide") }}</button>
          </p>
        </section>
        <section v-if="tab === 'blockages'" class="bar filters">
          <label v-for="(values, k) in options" :key="k">
            {{ te("ui." + k) ? u(k) : incident(k) }}
            <select v-model="filters[k]" :name="k">
              <option value="">
                {{ k === "breaker" ? incident("active") : u("all") }}
              </option>
              <option v-for="v in values" :key="v" :value="v">
                {{ field(k, v) }}
              </option>
            </select>
          </label>
          <button
            @click="
              filters = { scope: '', operation: '', severity: '', breaker: '' }
            "
          >
            {{ u("clear") }}
          </button>
        </section>
        <select
          v-if="tab === 'containers'"
          v-model="role"
          @change="
            page = 1;
            load();
          "
        >
          <option value="">{{ u("all") }}</option>
          <option
            v-for="k in [
              'STORAGE',
              'OUTPUT',
              'INPUT',
              'SUPPLY',
              'OVERFLOW',
              'EXCEPTION',
              'MIXED',
              'READ_ONLY',
            ]"
            :value="k"
          >
            {{ label(k) }}
          </option></select
        ><template v-if="cols.length">
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  <th v-for="k in cols">
                    {{
                      k === "enabled"
                        ? t("trust.access")
                        : te("ui." + (headers[k] || k))
                          ? u(headers[k] || k)
                          : incident(k)
                    }}
                  </th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="x in rows">
                  <td v-for="k in cols">
                    {{
                      k === "enabled"
                        ? t(
                            x.expired
                              ? "trust.expired"
                              : x.enabled
                                ? "trust.active"
                                : "trust.inactive",
                          )
                        : k === "mode"
                          ? t("trust." + x.mode)
                          : k.endsWith("_ms")
                            ? date(x[k])
                            : tab === "blockages"
                              ? field(k, x[k])
                              : typeof x[k] === "string"
                                ? label(x[k])
                                : x[k]
                    }}
                  </td>
                  <td>
                    <button
                      v-if="tab !== 'trusted-players'"
                      @click="details(x)"
                    >
                      {{ u("details") }}
                    </button>
                    <button
                      v-if="tab === 'containers' && status.canScan"
                      @click="
                        action('scan', {
                          scope: 'container',
                          containerId: x.id,
                        })
                      "
                    >
                      {{ u("rescanOne") }}
                    </button>
                    <button
                      v-if="
                        tab === 'orders' &&
                        ['QUEUED', 'WAITING', 'PICKING', 'DELIVERING'].includes(
                          x.status,
                        )
                      "
                      @click="
                        action('orders/' + x.id + '/cancel', {
                          expectedVersion: x.version,
                        })
                      "
                    >
                      {{ t("orders.cancel") }}
                    </button>
                    <button
                      v-if="tab === 'blockages' && x.recheck === 'READY'"
                      @click="
                        action('blockages/' + x.id + '/recheck', {
                          expectedEpoch: x.epoch,
                        })
                      "
                    >
                      {{ t("recovery.recheck") }}
                    </button>
                    <template v-if="tab === 'trusted-players'">
                      <button
                        v-for="grant in x.grants"
                        :key="grant.id"
                        @click="
                          action(
                            'trusted-players/' + x.id + '/grants/' + grant.id,
                            {},
                            'DELETE',
                          )
                        "
                      >
                        {{ t("orders.revoke") }} {{ grant.id.slice(0, 6) }} ·
                        {{ date(grant.expires_ms) }}
                      </button>
                      <button @click="player(x)">{{ u("edit") }}</button>
                      <button
                        v-if="x.canGrant"
                        @click="
                          action('trusted-players/' + x.id + '/grants', {
                            expectedVersion: x.version,
                          })
                        "
                      >
                        {{ t("orders.grant") }}
                      </button>
                      <button
                        v-if="x.enabled"
                        @click="
                          action(
                            'trusted-players/' + x.id,
                            { expectedVersion: x.version },
                            'DELETE',
                          )
                        "
                      >
                        {{ t("orders.revoke") }}
                      </button>
                    </template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
        <template v-if="!['overview', 'settings'].includes(tab)">
          <p v-if="!rows.length">{{ u("empty") }}</p>
          <el-pagination
            v-if="total > 30"
            v-model:current-page="page"
            :page-size="30"
            layout="prev,pager,next"
            :total="total"
            @current-change="refresh"
          />
        </template>
        <template v-if="tab === 'custom-items/unknown' && ruleRev !== null">
          <RuleEditor
            v-if="sample"
            :key="sample.variantId"
            :sample="sample"
            :categories="categories"
            @close="sample = null"
            @save="newRule"
          />
          <h2>{{ u("rules") }} · {{ ruleRev }}</h2>
          <details>
            <summary>{{ u("draft") }}</summary>
            <textarea
              v-model="rules"
              rows="14"
              :aria-label="u('rules')"
            ></textarea>
          </details>
          <button v-if="!sample" @click="publish">
            {{ t("custom.preview") }}
          </button>
          <button
            v-if="
              preview &&
              !sample &&
              preview.revision === status.revision &&
              ruleRev === status.ruleRevision
            "
            @click="
              action('custom-items/apply', {
                previewId: preview.previewId,
                expectedRuleRevision: ruleRev,
              })
            "
          >
            {{ t("custom.apply") }}
          </button>
          <button
            v-for="r in history"
            :key="r.revision"
            @click="rules = JSON.stringify(r.items, null, 2)"
          >
            {{ t("custom.rollback") }} {{ r.revision }}
          </button>
        </template>
        <aside v-if="tab === 'trusted-players' && edit && trustOptions">
          <TrustEditor
            :record="edit"
            :options="trustOptions"
            @close="edit = null"
            @save="save"
          />
        </aside>
        <template v-if="tab === 'settings'"
          ><p>{{ status.warehouseId }} · {{ status.configVersion }}</p>
          <section v-if="status.survey" aria-live="polite">
            <strong
              >{{ u("survey") }} ·
              {{ u("scan_" + status.survey.state) }}</strong
            >
            <p>
              {{ date(status.survey.started) }} · {{ u("coverage") }}
              {{ status.survey.done?.length ?? 0 }} /
              {{ status.survey.expected?.length ?? "—" }}
            </p>
            <progress
              v-if="status.survey.expected?.length"
              :value="status.survey.done.length"
              :max="status.survey.expected.length"
            ></progress>
            <details
              v-for="k in ['failed', 'unloaded', 'missingChunks', 'unresolved']"
              :key="k"
              v-show="status.survey[k]?.length"
            >
              <summary>
                {{ u("scan_" + k) }} ({{ status.survey[k]?.length }})
              </summary>
              <p>{{ status.survey[k]?.join(" · ") }}</p>
            </details>
            <button
              v-if="status.survey.state === 'RUNNING'"
              @click="action('scan/' + status.survey.id + '/cancel')"
            >
              {{ u("cancelSurvey") }}
            </button>
          </section>
          <p v-if="status.mode === 'live' && status.canScan" role="status">
            {{
              u(
                !status.liveEligible
                  ? "liveLocked"
                  : status.armed
                    ? "liveArmed"
                    : status.liveReady
                      ? "liveReady"
                      : "liveWaiting",
              )
            }}
          </p>
          <section class="bar">
            <button
              v-if="
                status.mode === 'live' &&
                status.canScan &&
                status.latch === 'REVIEW'
              "
              @click="action('control/recheck')"
            >
              {{ t("recovery.recheck") }}
            </button>
            <button
              v-for="k in status.mode === 'sim' ||
              (status.liveReady && !status.armed)
                ? ['pause', 'resume', 'stop', 'arm']
                : ['pause', 'resume', 'stop']"
              :class="{ danger: k === 'stop' }"
              @click="
                action(
                  'control/' + k,
                  k === 'arm'
                    ? {
                        warehouseId: status.warehouseId,
                        configVersion: status.configVersion,
                      }
                    : {},
                )
              "
            >
              {{ t("action." + k) }}</button><button
              @click="action('scan', { scope: 'all' })"
            >
              {{ t("action.scan") }}</button
            ><button
              @click="
                action('organize', {
                  scope: 'warehouse',
                  dryRun: true,
                  detail: true,
                })
              "
            >
              {{ u("preview") }} · {{ t("action.organize") }}</button
            ><button
              v-if="status.mode === 'sim'"
              @click="action('organize', { scope: 'warehouse', dryRun: false })"
            >
              {{ t("action.organize") }}</button
            ><button @click="action('config/preview')">
              {{ t("nav.settings") }} · {{ u("preview") }}</button
            ><button
              v-if="preview?.supported && preview.changed"
              @click="action('config/apply', { version: preview.version })"
            >
              {{ u("confirm") }}
            </button>
          </section></template
        >
        <section v-if="preview?.moves && tab === 'settings'">
          <h3>{{ u("movePreview") }} · {{ number(preview.moves.length) }}</h3>
          <p
            v-if="
              preview.revision !== status.revision ||
              preview.ruleRevision !== status.ruleRevision
            "
          >
            {{ u("outdatedPlan") }}
          </p>
          <p v-if="preview.limited">{{ u("partialPlan") }}</p>
          <p v-if="preview.unavailable.length">
            {{ u("scan_failed") }} · {{ preview.unavailable.join(" · ") }}
          </p>
          <table v-if="preview.moves.length">
            <thead>
              <tr>
                <th>#</th>
                <th>{{ u("item") }}</th>
                <th>{{ u("moveSlots") }}</th>
                <th>{{ u("reason") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(m, i) in preview.moves" :key="i">
                <td>{{ i + 1 }}</td>
                <td :title="m.variantId">
                  {{ m.baseId }} × {{ number(m.count) }}
                </td>
                <td>
                  {{ m.src }} [{{ m.from + 1 }}] → {{ m.dst }} [{{ m.to + 1 }}]
                </td>
                <td>{{ u("route_" + m.route) }} {{ m.category ?? "" }}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section
          v-else-if="preview && tab === 'custom-items/unknown'"
          aria-live="polite"
        >
          <p
            v-if="
              preview.revision !== status.revision ||
              ruleRev !== status.ruleRevision
            "
            class="warn"
          >
            {{ u("outdatedPlan") }}
          </p>
          <div class="tiles">
            <article
              v-for="k in [
                'affected',
                'conflicts',
                'permissions',
                'migrations',
              ]"
              :key="k"
            >
              {{ t("editor." + k) }}<strong>{{ number(preview[k]) }}</strong>
            </article>
          </div>
          <p v-for="(qty, k) in preview.restrictions" :key="k">
            {{ t("editor.restricted") }} · {{ label(k) }} × {{ number(qty) }}
          </p>
        </section>
        <article v-else-if="preview && tab === 'orders'">
          {{ label(preview.status) }} · {{ u("output") }}
          {{ preview.target ?? "—" }} · {{ t("trust.slots") }}
          {{ preview.slots }}
        </article>
        <pre v-else-if="preview">{{ preview }}</pre>
        <aside v-if="selected">
          <button @click="selected = null">{{ u("home") }}</button>
          <template v-if="tab === 'blockages' && selected.history">
            <h2>{{ incident(selected.reason_code) }}</h2>
            <p>
              {{ selected.target }} ·
              {{ field("operation", selected.operation) }} ·
              {{ incident(selected.breaker) }}
            </p>
            <article>
              <h3>{{ incident("nextStep") }}</h3>
              <p>{{ incident(selected.recheck) }}</p>
              <p v-if="selected.due_ms">
                {{ t("recovery.next") }} · {{ date(selected.due_ms) }}
              </p>
            </article>
            <dl class="facts">
              <dt>{{ u("scope") }}</dt>
              <dd>{{ incident(selected.scope) }}</dd>
              <dt>{{ incident("confidence") }}</dt>
              <dd>{{ incident(selected.confidence) }}</dd>
              <dt>{{ incident("failures") }}</dt>
              <dd>{{ number(selected.failures) }}</dd>
              <dt>{{ incident("successes") }}</dt>
              <dd>{{ selected.successes }} / {{ selected.threshold }}</dd>
              <dt>{{ incident("first") }}</dt>
              <dd>{{ date(selected.first_ms) }}</dd>
              <dt>{{ incident("last") }}</dt>
              <dd>{{ date(selected.last_ms) }}</dd>
              <template v-if="selected.resolved_ms"
                ><dt>{{ incident("resolved") }}</dt>
                <dd>{{ date(selected.resolved_ms) }}</dd></template
              >
            </dl>
            <h3>{{ incident("history") }}</h3>
            <p v-for="(event, i) in selected.history" :key="i">
              {{ date(event.at_ms) }} · {{ incident(event.event) }}
            </p>
          </template>
          <template v-else-if="tab === 'orders' && selected.id">
            <h2>{{ label(selected.status) }} · {{ selected.target ?? "—" }}</h2>
            <p>{{ t("trust.orderId") }} · {{ selected.id }}</p>
            <p v-if="selected.mode">
              {{ t("trust." + selected.mode) }} ·
              {{ date(selected.created_ms) }}
            </p>
            <p class="warn">{{ u("risk") }}</p>
            <article v-for="line in selected.lines" :key="line.variant_id">
              <h3>
                {{
                  te("item." + line.baseId.replace(":", "."))
                    ? t("item." + line.baseId.replace(":", "."))
                    : line.baseId
                }}
              </h3>
              <small
                >{{ line.baseId }} · {{ line.variant_id.slice(0, 10) }}</small
              >
              <progress
                :max="line.requested"
                :value="line.delivered"
                :aria-label="t('trust.delivered')"
              ></progress>
              <dl class="facts">
                <template
                  v-for="k in [
                    'requested',
                    'reserved',
                    'inTransit',
                    'delivered',
                    'remaining',
                  ]"
                  :key="k"
                >
                  <dt>
                    {{
                      t(
                        (["reserved", "inTransit"].includes(k)
                          ? "inventory."
                          : "trust.") + k,
                      )
                    }}
                  </dt>
                  <dd>{{ number(line[k]) }}</dd>
                </template>
              </dl>
            </article>
          </template>
          <template v-else-if="tab === 'tasks' && selected.kind">
            <h2>{{ label(selected.kind) }} · {{ label(selected.status) }}</h2>
            <small>{{ selected.id }} · {{ date(selected.created_ms) }}</small>
            <p v-if="selected.error_code" class="warn">
              {{ incident(selected.error_code) }}
            </p>
            <article v-if="selected.phase">
              <h3>{{ label(selected.phase) }}</h3>
              <template v-if="selected.transfer">
                <strong>{{ selected.transfer.item }}</strong>
                <p>{{ u("moveSlots") }}</p>
                <p>
                  {{ selected.transfer.source }} [{{
                    selected.transfer.sourceSlot
                  }}] → {{ selected.transfer.destination }} [{{
                    selected.transfer.destinationSlot
                  }}]
                </p>
                <p v-if="selected.transfer.recovery">
                  {{ label(selected.transfer.recovery) }}
                </p>
              </template>
              <progress
                :max="selected.planned"
                :value="selected.deposited"
                :aria-label="u('deposited')"
              ></progress>
              <dl class="facts">
                <template
                  v-for="key in ['planned', 'taken', 'deposited']"
                  :key="key"
                >
                  <dt>{{ u(key) }}</dt>
                  <dd>{{ number(selected[key]) }}</dd>
                </template>
              </dl>
            </article>
            <section v-if="selected.steps?.length" class="receipts">
              <h3>{{ u("receipts") }}</h3>
              <p
                v-for="step in selected.steps"
                :key="step.action"
                :class="{ warn: step.confirmed !== step.intents }"
              >
                {{ label(step.action) }} · {{ number(step.confirmed) }} /
                {{ number(step.intents) }}
              </p>
            </section>
            <p v-if="selected.reviewCheck">
              {{ u("reviewResult") }} · {{ label(selected.reviewCheck) }}
            </p>
            <p v-if="selected.resolution">
              {{ u("resolution") }} · {{ label(selected.resolution) }}
            </p>
          </template>
          <pre v-else>{{ selected }}</pre>
          <section
            v-if="
              status.canScan &&
              status.mode === 'live' &&
              status.latch === 'REVIEW' &&
              selected.phase === 'REVIEW' &&
              selected.transfer
            "
          >
            <p>{{ u("settleHelp") }}</p>
            <button
              v-for="reason in ['RESTORED_SOURCE', 'RECONCILED_EXTERNALLY']"
              :key="reason"
              @click="
                action('control/settle', {
                  task: selected.id,
                  reason,
                  confirm: true,
                })
              "
            >
              {{ u(reason) }}
            </button>
          </section>
        </aside>
      </main>
    </div></el-config-provider
  >
</template>
<style>
* {
  box-sizing: border-box;
}
body {
  font:
    14px/1.55 system-ui,
    sans-serif;
  color: #1c3441;
  background: #f3f6f8;
}
header,
.bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
header {
  padding: 15px 3%;
  background: #122d38;
  color: white;
}
header strong {
  font-size: 21px;
}
b {
  color: #68e6c1;
}
em {
  font-style: normal;
  background: #20534e;
  color: #aff7dd;
  border-radius: 5px;
  padding: 4px 10px;
}
.spacer {
  flex: 1;
}
.layout {
  display: grid;
  grid-template-columns: 210px minmax(0, 1fr);
  min-height: calc(100vh - 68px);
}
nav {
  background: white;
  padding: 25px 14px;
}
button,
input,
select,
textarea {
  font: inherit;
  border: 1px solid #d3dfe3;
  background: white;
  border-radius: 7px;
  padding: 7px 12px;
  color: #183849;
}
button {
  cursor: pointer;
}
button:hover,
.current,
.primary {
  color: white;
  background: #087963;
}
nav button {
  width: 100%;
  text-align: left;
  margin: 3px 0;
  border: 0;
  padding: 11px 15px;
}
main {
  padding: 20px 4%;
  overflow-wrap: anywhere;
}
.tiles {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
article {
  background: white;
  padding: 20px;
  flex: 1;
  min-width: 120px;
  border: 1px solid #e3e9ec;
  border-radius: 12px;
}
article strong {
  font-size: 26px;
  display: block;
}
.map {
  display: grid;
  gap: 12px;
  padding: 16px;
  grid-auto-columns: minmax(140px, 1fr);
  align-items: start;
  max-height: 480px;
  background:
    linear-gradient(#dae6ea 1px, transparent 1px),
    linear-gradient(90deg, #dae6ea 1px, white 1px);
  background-size: 28px 28px;
  border-radius: 12px;
  overflow: auto;
}
.map button {
  width: 100%;
  margin-bottom: 4px;
  box-shadow: 0 3px 10px #173c4820;
  border-top: 4px solid #119b85;
}
.map button.stale {
  border-top-color: #c97722;
}
.filters label {
  display: grid;
  gap: 4px;
}
.filters {
  align-items: end;
}
.facts {
  display: grid;
  grid-template-columns: 1fr 1.5fr;
  gap: 8px;
}
.facts dd {
  margin: 0;
  text-align: right;
}
small {
  display: block;
  opacity: 0.76;
}
.scroll {
  overflow: auto;
  margin: 16px 0;
}
table {
  border-collapse: collapse;
  width: 100%;
  text-align: left;
  background: white;
  white-space: nowrap;
}
th,
td {
  padding: 12px;
  border-bottom: 1px solid #edf1f3;
}
th {
  color: #506775;
}
.warn,
.danger {
  background: #fff0df;
  color: #943a15;
}
p.warn,
pre {
  padding: 15px;
  border-radius: 8px;
}
pre,
textarea {
  white-space: pre-wrap;
  background: white;
  width: 100%;
  font: 14px/1.6 monospace;
  word-break: break-all;
}
.search {
  width: min(420px, 100%);
}
aside {
  position: fixed;
  right: 0;
  top: 0;
  bottom: 0;
  width: min(480px, 100%);
  background: #edf3f6;
  padding: 20px;
  overflow: auto;
  box-shadow: -10px 0 40px #14394930;
  z-index: 5;
}
aside progress {
  width: 100%;
  accent-color: #087963;
}
aside article {
  margin-top: 12px;
}
aside article strong {
  font-size: 18px;
}
@media (max-width: 760px) {
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tiles article {
    min-width: 0;
    padding: 12px;
  }
  .tiles article:first-child {
    grid-column: 1/-1;
  }
  .bar input,
  .bar select,
  .bar label {
    max-width: 100%;
  }
  .facts {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .layout {
    display: block;
  }
  nav {
    display: flex;
    overflow: auto;
    padding: 4px;
  }
  nav button {
    white-space: nowrap;
  }
  .map {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    padding: 15px;
    height: auto;
  }
  .map button {
    position: static;
    transform: none;
  }
  header input {
    width: 180px;
  }
  main {
    padding: 12px;
  }
}
</style>
