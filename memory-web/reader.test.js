import { expect, test } from "bun:test";
import { findMatches, render } from "./src/reader.js";

test("reading view renders Markdown tables and lists with inert raw HTML and stable heading anchors", () => {
  const { html, outline } = render("# 清单\n# 清单\n- 到店\n\n| 类别 |\n| --- |\n| 资料 |\n<script>alert(1)</script>");
  expect(html).toContain("<table>");
  expect(html).toContain("<li>");
  expect(html).not.toContain("<script>");
  expect(outline.map(h => h.id)).toEqual(["section-0", "section-1"]);
});
test("multi-term search spans fields and previews the actual body hit", () => {
  const doc = { type:"topic", name:"topic-kit.md", title:"Kit", summary:"Checklist", keywords:["travel"], body:"开头。".repeat(80) + "带上帐篷。" };
  const [result] = findMatches([doc], "topic", "TRAVEL 帐篷");
  expect(result.snippet).toContain("帐篷");
  expect(result.snippet.startsWith("…")).toBe(true);
  expect(findMatches([doc], "session", "帐篷")).toEqual([]);
});
