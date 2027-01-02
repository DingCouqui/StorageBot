<script setup>
import { ref, computed } from "vue";
import { useI18n } from "vue-i18n";
const { t } = useI18n();
const props = defineProps({ sample: Object, categories: Array });
const emit = defineEmits(["save", "close"]);
const suffix = props.sample.variantId.slice(0, 10);
const id = ref("custom:item_" + suffix),
  zh = ref(""),
  en = ref(""),
  category = ref(""),
  policy = ref("READ_ONLY");
const fields = ref(Object.keys(props.sample.safe));
const needsCategory = computed(
  () => !["IGNORE", "READ_ONLY"].includes(policy.value),
);
function save() {
  if (
    !fields.value.length ||
    !zh.value ||
    !en.value ||
    (needsCategory.value && !category.value)
  )
    return;
  emit("save", {
    id: id.value,
    baseId: props.sample.baseId,
    names: { "zh-CN": zh.value, "en-US": en.value },
    category: category.value || null,
    policy: policy.value,
    rules: [
      {
        id: "match_" + suffix,
        priority: 1,
        enabled: true,
        match: Object.fromEntries(
          fields.value.map((k) => [k, props.sample.safe[k]]),
        ),
      },
    ],
  });
}
</script>
<template>
  <form @submit.prevent="save" class="rule-form">
    <strong>{{ sample.baseId }} · {{ suffix }}</strong>
    <span>{{
      sample.locations
        .map((l) => l.label + " [" + l.slot + "] × " + l.count)
        .join(" · ")
    }}</span>
    <fieldset>
      <legend>{{ t("editor.fields") }}</legend>
      <label v-for="(v, k) in sample.safe" :key="k">
        <input type="checkbox" v-model="fields" :value="k" /> {{ k }} ·
        {{ JSON.stringify(v) }}
      </label>
    </fieldset>
    <label
      >{{ t("editor.id")
      }}<input v-model.trim="id" pattern="custom:[a-zA-Z0-9_.:&#45;]+" required
    /></label>
    <label
      >{{ t("editor.zh") }}<input name="name-zh" v-model.trim="zh" required
    /></label>
    <label
      >{{ t("editor.en") }}<input name="name-en" v-model.trim="en" required
    /></label>
    <label
      >{{ t("custom.policy")
      }}<select v-model="policy">
        <option
          v-for="p in [
            'READ_ONLY',
            'IGNORE',
            'MOVE_WHOLE_STACK',
            'NO_MERGE',
            'NORMAL',
          ]"
          :key="p"
          :value="p"
        >
          {{ t("custom." + p) }}
        </option>
      </select></label
    >
    <label
      >{{ t("editor.category")
      }}<select v-model="category" :required="needsCategory">
        <option value="">—</option>
        <option v-for="c in categories" :key="c" :value="c">{{ c }}</option>
      </select></label
    >
    <small>{{ t("editor.safety") }}</small>
    <div class="bar">
      <button class="primary" :disabled="!fields.length">
        {{ t("editor.save") }}
      </button>
      <button type="button" @click="emit('close')">
        {{ t("editor.cancel") }}
      </button>
    </div>
  </form>
</template>
<style scoped>
.rule-form {
  display: grid;
  gap: 12px;
  padding: 18px;
  background: white;
  border: 1px solid #d3dfe3;
  border-radius: 12px;
  margin: 12px 0;
}
label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
input:not([type="checkbox"]),
select {
  flex: 1;
  min-width: 140px;
}
fieldset {
  border: 1px solid #d3dfe3;
  min-width: 0;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>
