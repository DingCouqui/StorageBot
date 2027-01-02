<script setup>
import { ref, computed } from "vue";
import { useI18n } from "vue-i18n";
const { t } = useI18n();
const props = defineProps({ record: Object, options: Object });
const emit = defineEmits(["save", "close"]);
const original = props.record;
const uuid = ref(original.player_uuid ?? "");
const enabled = ref(original.id ? !!original.enabled : true);
const rights = ref(
  original.id
    ? JSON.parse(original.permissions_json)
    : {
        channels: ["WEB"],
        actions: ["QUERY"],
        modes: [],
        fixedLabels: [],
      },
);
const limited = ref(rights.value.categories !== undefined);
const expiry = ref(
  original.expires_ms == null
    ? ""
    : new Date(original.expires_ms).toISOString().slice(0, -1),
);
const choices = computed(() => ({
  channels: ["WEB", "WHISPER", "PUBLIC"],
  actions: ["QUERY", "ORDER", "CANCEL_OWN"],
  modes: ["DYNAMIC", "FIXED"],
  fixedLabels: [
    ...new Set([...props.options.fixedLabels, ...rights.value.fixedLabels]),
  ],
}));
const categories = ref([
  ...new Set([...props.options.categories, ...(rights.value.categories ?? [])]),
]);
function save() {
  const permissions = { ...rights.value };
  if (!limited.value) delete permissions.categories;
  else permissions.categories ??= [];
  if (permissions.maxUnits === "") delete permissions.maxUnits;
  emit("save", {
    uuid: uuid.value,
    enabled: enabled.value,
    permissions,
    expires: expiry.value ? Date.parse(expiry.value + "Z") : null,
    expectedVersion: original.version,
  });
}
</script>
<template>
  <form class="trust-form" @submit.prevent="save">
    <h2>{{ t(original.id ? "trust.modify" : "trust.create") }}</h2>
    <p v-if="original.id" class="warn">{{ t("trust.warning") }}</p>
    <label
      >UUID<input
        name="uuid"
        autocomplete="off"
        required
        :readonly="!!original.id"
        v-model.trim="uuid"
        pattern="[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}"
    /></label>
    <label
      ><input type="checkbox" name="enabled" v-model="enabled" />{{
        t("trust.active")
      }}</label
    >
    <fieldset v-for="(values, k) in choices" :key="k">
      <legend>{{ t("trust." + k) }}</legend>
      <label v-for="v in values" :key="v">
        <input type="checkbox" :name="k" :value="v" v-model="rights[k]" />{{
          k === "fixedLabels" ? v : t("trust." + v)
        }}
      </label>
      <small v-if="!values.length">{{ t("ui.empty") }}</small>
    </fieldset>
    <fieldset>
      <legend>{{ t("trust.categories") }}</legend>
      <label
        ><input
          type="checkbox"
          name="limited"
          v-model="limited"
          @change="rights.categories ??= []"
        />{{ t("trust.limited") }}</label
      >
      <div v-if="limited">
        <label v-for="v in categories" :key="v"
          ><input
            name="category"
            type="checkbox"
            :value="v"
            v-model="rights.categories"
          />{{ v }}</label
        >
        <small v-if="!rights.categories?.length">{{ t("trust.none") }}</small>
      </div>
    </fieldset>
    <label
      >{{ t("trust.limit")
      }}<input
        type="number"
        name="maxUnits"
        min="1"
        step="1"
        v-model.number="rights.maxUnits"
        :placeholder="String(options.maxUnits ?? '—')"
    /></label>
    <label
      >{{ t("ui.expires") }} (UTC)<input
        name="expires"
        type="datetime-local"
        step="0.001"
        v-model="expiry"
    /></label>
    <small>{{ t("trust.hint") }}</small>
    <div class="bar">
      <button class="primary" type="submit">{{ t("ui.save") }}</button>
      <button type="button" @click="emit('close')">
        {{ t("editor.cancel") }}
      </button>
    </div>
  </form>
</template>
<style scoped>
.trust-form {
  display: grid;
  gap: 12px;
}
h2,
p {
  margin: 0;
}
label {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
input:not([type="checkbox"]) {
  width: 100%;
  min-width: 0;
}
fieldset {
  border: 1px solid #cedce1;
  background: white;
  border-radius: 8px;
  min-width: 0;
}
fieldset label {
  display: inline-flex;
  margin: 3px 12px 3px 0;
}
legend {
  font-weight: 600;
}
</style>
