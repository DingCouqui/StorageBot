<script setup>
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
  stock = ref([]),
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
  draft = ref(""),
  secret = ref(""),
  edit = ref(""),
  error = ref(""),
  life = ref({}),
  role = ref(""),
  ruleRev = ref(0);
const metrics = ["observed", "available", "reserved", "inTransit", "uncertain"];
const socket = io({ autoConnect: false });
let timer,
  seq = 0;
function refresh() {
  clearTimeout(timer);
  timer = setTimeout(load, 180);
}
socket.on("connect", refresh);
socket.on("order:ready", ({ box }) =>
  ElMessage.success(t("orders.ready", { box })),
);
socket.on("order:blocked", () => ElMessage.warning(label("REVIEW")));
socket.onAny(refresh);
async function api(path, body, method = "POST") {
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
  if (!r.ok) throw Error(json.message || u("failed"));
  return json;
}
function login() {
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
    selected.value = ["containers", "blockages", "tasks"].includes(tab.value)
      ? (await api(tab.value + "/" + x.id)).data
      : x;
  } catch (e) {
    ElMessage.error(e.message);
  }
}
function player(p) {
  edit.value = p?.id || "";
  draft.value = JSON.stringify(
    p
      ? {
          uuid: p.player_uuid,
          enabled: !!p.enabled,
          permissions: JSON.parse(p.permissions_json),
          expires: p.expires_ms,
          expectedVersion: p.version,
        }
      : {
          uuid: "",
          enabled: true,
          permissions: {
            actions: ["QUERY", "ORDER", "CANCEL_OWN"],
            channels: ["WEB"],
            modes: ["DYNAMIC"],
            fixedLabels: [],
            maxUnits: 64,
          },
          expires: null,
        },
    null,
    2,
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
      const [i, b] = await Promise.all([
        api("inventory?limit=200"),
        api("containers?limit=200"),
      ]);
      if (gen === seq) {
        stock.value = i.data;
        boxes.value = b.data;
      }
    } else if (k === "survival") {
      life.value = (await api(k)).data;
      rows.value = (await api(k + "/deaths")).data;
    } else if (k !== "settings") {
      const r = await api(
        k +
          "?expand=variant&page=" +
          page.value +
          "&limit=30&q=" +
          encodeURIComponent(query.value) +
          (k === "containers" && role.value ? "&role=" + role.value : ""),
      );
      if (gen !== seq) return;
      rows.value = r.data;
      total.value = r.total;
      if (k === "orders") {
        points.value = (await api("delivery-points")).data;
        if (!points.value.modes.includes(mode.value))
          mode.value = points.value.modes[0];
        if (!points.value.fixedLabels.includes(fixedLabel.value))
          fixedLabel.value = points.value.fixedLabels[0];
      }
      if (k === "custom-items/unknown" && !ruleRev.value) {
        await reloadRules();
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
async function reloadRules() {
  const r = (await api("custom-items/rules")).data;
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
  ruleRev.value = 0;
  title();
  load();
});
watch([mode, fixedLabel, cart, rules], () => (preview.value = null), {
  deep: true,
});
watch(query, () => {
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
  player();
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
    const r = (await api(path, b, method)).data;
    if (path.endsWith("preview") || b.dryRun) preview.value = r;
    else {
      preview.value = null;
      ElMessage.success(u("done"));
      selected.value = r?.token ? null : r;
      if (r?.token) secret.value = r.token;
      if (path === "orders") cart.value = [];
      if (path === "custom-items/apply") await reloadRules();
    }
    load();
  } catch (e) {
    ElMessage.error(e.message);
  }
}
function save() {
  try {
    action(
      "trusted-players" + (edit.value ? "/" + edit.value : ""),
      JSON.parse(draft.value),
      edit.value ? "PATCH" : "POST",
    );
  } catch {
    ElMessage.error(u("failed"));
  }
}
function newRule(x) {
  try {
    const items = JSON.parse(rules.value),
      id = x.variantId.slice(0, 10);
    items.push({
      id: "custom:item_" + id,
      baseId: x.baseId,
      names: { "zh-CN": "", "en-US": "" },
      category: null,
      policy: "READ_ONLY",
      rules: [{ id: "match_" + id, priority: 1, enabled: true, match: x.safe }],
    });
    rules.value = JSON.stringify(items, null, 2);
  } catch {
    ElMessage.error(u("failed"));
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
      blockages: ["scope", "operation", "reason_code", "policy", "due_ms"],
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
        <p v-if="error" class="warn">{{ error }}</p>
        <template v-if="tab === 'overview'">
          <div class="tiles">
            <article v-for="k in metrics" :key="k">
              {{ t("inventory." + k)
              }}<strong>{{
                number(stock.reduce((n, x) => n + x[k], 0))
              }}</strong>
            </article>
          </div>
          <section class="bar">
            <h2>{{ u("map") }}</h2>
            <span class="spacer"></span>{{ u("coverage") }}
            {{ status.coverage?.verified }} / {{ status.coverage?.total }}
          </section>
          <div class="map">
            <button
              v-for="a in boxes"
              :key="a.id"
              :style="{
                left:
                  5 +
                  (88 * (a.at[0] - Math.min(...boxes.map((x) => x.at[0])))) /
                    Math.max(
                      1,
                      Math.max(...boxes.map((x) => x.at[0])) -
                        Math.min(...boxes.map((x) => x.at[0])),
                    ) +
                  '%',
                top: a.at[2] * 10 + '%',
              }"
              @click="selected = a"
            >
              {{ a.label }}<small>{{ label(a.role) }}</small>
            </button>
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
                      v-if="tab === 'custom-items/unknown'"
                      @click="newRule(x)"
                    >
                      {{ u("copy") }}</button><button
                      v-if="x.available"
                      @click="add(x)"
                    >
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
        <select v-if="tab === 'containers'" v-model="role" @change="load">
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
                    {{ te("ui." + (headers[k] || k)) ? u(headers[k] || k) : k }}
                  </th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="x in rows">
                  <td v-for="k in cols">
                    {{
                      k.endsWith("_ms")
                        ? date(x[k])
                        : typeof x[k] === "string"
                          ? label(x[k])
                          : x[k]
                    }}
                  </td>
                  <td>
                    <button @click="details(x)">{{ u("details") }}</button>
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
                        ['QUEUED', 'WAITING', 'DELIVERING'].includes(x.status)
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
                      v-if="tab === 'blockages'"
                      @click="
                        action('blockages/' + x.id + '/recheck', {
                          expectedEpoch: x.epoch,
                        })
                      "
                    >
                      {{ t("recovery.recheck") }}
                    </button>
                    <template v-if="tab === 'trusted-players'"
                      ><button
                        v-for="grant in x.grants"
                        @click="
                          action(
                            'trusted-players/' + x.id + '/grants/' + grant.id,
                            {},
                            'DELETE',
                          )
                        "
                      >
                        {{ t("orders.revoke") }}
                        {{ grant.id.slice(0, 6) }}</button
                      ><button @click="player(x)">{{ u("edit") }}</button
                      ><button
                        @click="action('trusted-players/' + x.id + '/grants')"
                      >
                        {{ t("orders.grant") }}</button
                      ><button
                        @click="
                          action(
                            'trusted-players/' + x.id,
                            { expectedVersion: x.version },
                            'DELETE',
                          )
                        "
                      >
                        {{ t("orders.revoke") }}
                      </button></template
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div></template
        >
        <template v-if="!['overview', 'settings'].includes(tab)"
          ><p v-if="!rows.length">{{ u("empty") }}</p>
          <el-pagination
            v-if="total > 30"
            v-model:current-page="page"
            :page-size="30"
            layout="prev,pager,next"
            :total="total"
            @current-change="refresh"
        /></template>
        <template v-if="tab === 'custom-items/unknown'"
          ><h2>{{ u("rules") }} · {{ ruleRev }}</h2>
          <p>{{ u("draft") }}</p>
          <textarea v-model="rules" rows="14"></textarea
          ><button @click="publish">{{ t("custom.preview") }}</button
          ><button
            v-if="preview"
            @click="
              action('custom-items/apply', {
                previewId: preview.previewId,
                expectedRuleRevision: ruleRev,
              })
            "
          >
            {{ t("custom.apply") }}</button
          ><button
            v-for="r in history"
            @click="rules = JSON.stringify(r.items, null, 2)"
          >
            {{ t("custom.rollback") }} {{ r.revision }}
          </button></template
        >
        <template v-if="tab === 'trusted-players'"
          ><p v-if="secret">{{ u("notice") }} {{ secret }}</p>
          <textarea rows="12" v-model="draft"></textarea
          ><button @click="player()">{{ u("add") }}</button
          ><button @click="save">{{ u("save") }}</button></template
        >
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
        <pre v-else-if="preview">{{ preview }}</pre>
        <aside v-if="selected">
          <button @click="selected = null">{{ u("home") }}</button>
          <pre>{{ selected }}</pre>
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
  position: relative;
  height: 300px;
  background:
    linear-gradient(#dae6ea 1px, transparent 1px),
    linear-gradient(90deg, #dae6ea 1px, white 1px);
  background-size: 28px 28px;
  border-radius: 12px;
  overflow: auto;
}
.map button {
  position: absolute;
  transform: translateX(-35%);
  box-shadow: 0 3px 10px #173c4820;
  border-top: 4px solid #119b85;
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
@media (max-width: 760px) {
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
