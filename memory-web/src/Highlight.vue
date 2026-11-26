<script setup>
import { computed } from "vue";
const props = defineProps({ text: String, query: String });
const runs = computed(() => {
  const words = props.query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [{ text: props.text }];
  const pattern = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return props.text.split(new RegExp(`(${pattern})`, "ig")).map((text, i) => ({ text, hit: i % 2 }));
});
</script>
<template><template v-for="(run, i) in runs" :key="i"><mark v-if="run.hit">{{ run.text }}</mark><template v-else>{{ run.text }}</template></template></template>
