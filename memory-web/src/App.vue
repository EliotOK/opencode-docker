<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import Highlight from "./Highlight.vue";
import { findMatches, render } from "./reader.js";

const labels = { "": "全部", long_term: "长期记忆", topic: "主题卡", session: "会话记录" };
const spaceLabels = { shared: "共享空间", private: "私有空间", both: "共享和私有空间" };
const docKey = doc => `${doc.space}/${doc.name}`;
const docs = ref([]), scope = ref(""), loading = ref(true), error = ref("");
const q = ref(""), type = ref(""), name = ref(""), reader = ref(null);
function restore() {
  const p = new URLSearchParams(location.search);
  q.value = (p.get("q") || "").slice(0, 500);
  type.value = Object.hasOwn(labels, p.get("type")) ? p.get("type") : "";
  name.value = p.get("name") || "";
}
function navigate(push = false) {
  const p = new URLSearchParams();
  for (const [k,v] of Object.entries({ q:q.value, type:type.value, name:name.value })) if (v) p.set(k,v);
  history[push ? "pushState" : "replaceState"]({}, "", "/" + (p.size ? `?${p}` : ""));
}
function filter(key) { type.value = key; name.value = ""; navigate(); }
async function open(doc) {
  const wasList = !name.value;
  name.value = docKey(doc); navigate(wasList);
  await nextTick(); reader.value?.scrollTo(0, 0); reader.value?.focus();
}
async function load() {
  loading.value = true; error.value = "";
  try {
    const r = await fetch("/api/library"); if (!r.ok) throw Error();
    const result = await r.json(); docs.value = result.docs; scope.value = result.scope;
  } catch { error.value = "读取失败，请确认本地记忆服务仍在运行。"; }
  finally { loading.value = false; }
}
restore();
onMounted(() => { load(); addEventListener("popstate", restore); });
onUnmounted(() => removeEventListener("popstate", restore));
const matches = computed(() => findMatches(docs.value, type.value, q.value));
const selected = computed(() => matches.value.find(({doc}) => docKey(doc) === name.value ||
  (scope.value !== "both" && doc.name === name.value))?.doc ?? matches.value[0]?.doc);
const article = computed(() => render(selected.value?.body || ""));
</script>

<template>
<main :class="{ reading: name && selected }">
  <header><div><small>WORKSPACE &nbsp;/&nbsp; MEMORY</small><h1>记忆手册<span>。</span></h1></div>
    <div class="status">{{ spaceLabels[scope] || '本地空间' }} · 只读 <button @click="load" :disabled="loading">刷新</button></div></header>
  <p v-if="error" role="alert">{{ error }}</p>
  <div class="layout">
    <aside><div class="filters"><label>检索馆藏<input v-model="q" type="search" maxlength="500" placeholder="输入关键词，查找一段记忆…" @input="name=''; navigate()"></label>
      <nav><button v-for="(label,key) in labels" :key="key" :aria-pressed="type===key" @click="filter(key)">{{ label }}</button></nav>
      <small aria-live="polite">{{ loading ? '正在读取…' : `共 ${matches.length} 篇` }}</small></div>
      <div class="timeline"><template v-for="({doc,snippet},i) in matches" :key="docKey(doc)">
        <h3 v-if="doc.date !== matches[i-1]?.doc.date">{{ doc.date }}</h3>
        <button class="entry" :aria-current="doc===selected ? 'page' : undefined" @click="open(doc)">
          <small>{{ labels[doc.type] }}<template v-if="scope==='both'"> · {{ spaceLabels[doc.space] }}</template></small><strong><Highlight :text="doc.title" :query="q"/></strong>
          <span v-if="snippet"><Highlight :text="snippet" :query="q"/></span>
        </button></template>
        <p v-if="!loading && !matches.length">{{ docs.length ? '没有匹配结果，试试其他关键词。' : '这个空间还没有记忆。' }}</p>
      </div>
    </aside>
    <article ref="reader" tabindex="-1">
      <template v-if="selected"><button class="back" @click="name=''; navigate()">← 返回列表</button>
        <small>{{ labels[selected.type] }}　/　{{ selected.date }}<template v-if="scope==='both'">　/　{{ spaceLabels[selected.space] }}</template></small><h2>{{ selected.title }}</h2>
        <p v-if="selected.title!==selected.summary">{{ selected.summary }}</p>
        <div class="meta">{{ selected.name }} <span v-for="k in selected.keywords" :key="k">#{{ k }} </span></div>
        <details v-if="article.outline.length" :key="docKey(selected)"><summary>章节目录 · {{ article.outline.length }}</summary>
          <ul><li v-for="h in article.outline" :key="h.id"><a :href="'#'+h.id">{{ h.title }}</a></li></ul></details>
        <div class="prose" v-html="article.html"></div>
      </template><p v-else>{{ loading ? '正在整理书架…' : '选择一篇记忆开始阅读。' }}</p>
    </article>
  </div>
</main>
</template>
