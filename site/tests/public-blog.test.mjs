import assert from "node:assert/strict";
import test from "node:test";
import { blogUrl, fetchBlogFacets, fetchBlogPage, loadBlog, loadBlogEntry, postUrl, readEntry } from "../features/islands/publication.ts";
import { createDemoDocument, readDemo, readDemoPreview, storeDemo } from "../features/islands/writing/demo.ts";

const base = "https://engine.test";
const site = { handle:"mori", title:"海港", subtitle:"沿路的记录", status:"active", custom_domain:"notes.example", tenant_id:"private" };
const post = { slug:"冬 #1?", visibility:"public", title:"山路", summary:"初雪之前", tags:["徒步"],
  published_at:"2026-12-01T10:05:00Z", snapshot_markdown:"山".repeat(351), fallback_markdown:"备用正文" };

test("Go lists only public summaries, keeping both Markdown copies and tenant data off the page", async t => {
  const posts = [post, { ...post, visibility:"private" }, { ...post, visibility:"unlisted" },
    { ...post, slug:"notes", tags:null, snapshot_markdown:"", fallback_markdown:"雨".repeat(701) }];
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({site,posts}));
  const blog = await loadBlog(base,"Mori");
  assert.equal(fetch.mock.callCount(),1);
  const [path,opts] = fetch.mock.calls[0].arguments;
  assert.equal(path,"https://engine.test/public/v1/sites/Mori/posts?summary_only=1");
  assert.equal(opts.cache,"no-store");
  assert.equal(blog.title,"海港");
  assert.equal("tenant_id" in blog,false);
  assert.deepEqual(blog.posts.map(p=>p.slug),[post.slug,"notes"]);
  const {image,...entry} = blog.posts[0];
  assert.equal(image,"");
  assert.deepEqual(entry,{slug:post.slug,title:"山路",summary:"初雪之前",tags:["徒步"],date:post.published_at,minutes:2});
  assert.deepEqual(blog.posts[1].tags,[]);
  assert.equal(blog.posts[1].minutes,3);
});

test("null means empty, a mismatched, disabled or absent site is never substituted", async t => {
  const fetch=t.mock.method(globalThis,"fetch",async()=>Response.json({site,posts:null}));
  assert.deepEqual((await loadBlog(base,"notes.example")).posts,[]);
  assert.equal(await loadBlog(base,"other"),"missing");
  fetch.mock.mockImplementationOnce(async()=>Response.json({site:{...site,status:"inactive"},posts:[post]}));
  assert.equal(await loadBlog(base,"mori"),"missing");
  fetch.mock.mockImplementationOnce(async()=>new Response(null,{status:404}));
  assert.equal(await loadBlog(base,"mori"),"missing");
});

test("blog and reader reject invalid path segments before contacting the engine", async t => {
  const fetch=t.mock.method(globalThis,"fetch",async()=>new Response());
  for (const invalid of ["",".","..","a/b","a\\b"]) {
    assert.equal(await loadBlog(base,invalid),"missing");
    await assert.rejects(readEntry("mori",invalid,new AbortController().signal));
  }
  assert.equal(fetch.mock.callCount(),0);
});

test("loadBlogEntry resolves direct single-post snapshots for /blog/<slug> and /blog/<handle>/<slug> while rejecting private or invalid targets", async t => {
  const directPost = {
    slug: "claude-zh-wsl2-isolated-mirror-guide",
    visibility: "public",
    title: "在 Windows 上优雅用 Claude：美区隔离 + 全自动中文镜像",
    summary: "WSL2 隔离与中文镜像指南",
    tags: ["Claude", "WSL2"],
    published_at: "2026-12-17T08:42:04Z",
    cover_image: "/api/engine/api/v1/blobs/01a28329-907b-7c0e-a532-732735f2c3a7",
    reading_minutes: 19,
    snapshot_markdown: "# 在 Windows 上优雅用 Claude\n\n![宽屏](/api/engine/api/v1/blobs/01a28329-907b-7c0e-a532-732735f2c3a7)",
  };
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ site, post: directPost }));

  const hit = await loadBlogEntry(base, "mori", directPost.slug);
  assert.notEqual(typeof hit, "string");
  assert.equal(fetch.mock.calls[0].arguments[0], "https://engine.test/public/v1/sites/mori/posts/claude-zh-wsl2-isolated-mirror-guide");
  assert.equal(hit.blog.handle, "mori");
  assert.equal(hit.entry.slug, directPost.slug);
  assert.equal(hit.entry.image, directPost.cover_image);
  assert.equal(hit.entry.minutes, 19);
  assert.equal(hit.body, directPost.snapshot_markdown);
  assert.equal(postUrl(hit.blog, hit.entry.slug), "/blog/mori/claude-zh-wsl2-isolated-mirror-guide");

  // Unlisted posts resolve via direct URL, while private/members_only posts return "missing"
  fetch.mock.mockImplementationOnce(async () => Response.json({ site, post: { ...directPost, visibility: "unlisted" } }));
  const unlistedHit = await loadBlogEntry(base, "mori", directPost.slug);
  assert.notEqual(typeof unlistedHit, "string");
  assert.equal(unlistedHit.visibility, "unlisted");

  fetch.mock.mockImplementationOnce(async () => Response.json({ site, post: { ...directPost, visibility: "members_only" } }));
  assert.equal(await loadBlogEntry(base, "mori", directPost.slug), "missing");

  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
  assert.equal(await loadBlogEntry(base, "mori", "nonexistent-slug"), "missing");

  assert.equal(await loadBlogEntry(base, "mori", "../secret"), "missing");
});

test("failures are separate from an empty blog", async t => {
  const fetch=t.mock.method(globalThis,"fetch",async()=>{throw new Error("offline")});
  for(const response of [new Response(null,{status:503}),new Response(null,{status:429}),new Response("bad JSON"),Response.json({site})]) {
    fetch.mock.mockImplementationOnce(async()=>response);
    assert.equal(await loadBlog(base,"mori"),"unavailable");
  }
  assert.equal(await loadBlog(base,"mori"),"unavailable");
});

test("reader uses encoded paths without credentials and reads the original snapshot before fallback", async t => {
  const fetch=t.mock.method(globalThis,"fetch",async()=>Response.json({site,post}));
  const {signal}=new AbortController();
  assert.equal(await readEntry("mori",post.slug,signal),post.snapshot_markdown);
  const [path,opts] = fetch.mock.calls[0].arguments;
  assert.equal(path,"/api/engine/public/v1/sites/mori/posts/%E5%86%AC%20%231%3F");
  assert.equal(opts.credentials,"omit");
  assert.equal(opts.cache,"no-store");
  assert.equal(opts.signal,signal);
  fetch.mock.mockImplementationOnce(async()=>Response.json({site,post:{...post,snapshot_markdown:""}}));
  assert.equal(await readEntry("mori",post.slug,signal),"备用正文");
});

test("changed, cross-blog or nonpublic articles cannot render",async t=>{
  const fetch=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  const read=()=>readEntry("mori",post.slug,new AbortController().signal);
  for(const data of [{site:{...site,handle:"other"},post},{site:{...site,status:"disabled"},post},
    {site,post:{...post,slug:"moved"}},{site,post:{...post,visibility:"unlisted"}},{site,post:{...post,visibility:"private"}}]){
    fetch.mock.mockImplementationOnce(async()=>Response.json(data));
    await assert.rejects(read,/文章已变更/);
  }
  await assert.rejects(read,/文章不可用/);
});

test("loadBlog parses pagination metadata and fetchBlogPage/fetchBlogFacets handle filters cleanly", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    site,
    posts: [post],
    has_more: true,
    next_cursor: "cur-123",
    total: 48,
  }));
  const initial = await loadBlog(base, "mori", { limit: 12 });
  assert.equal(fetch.mock.calls[0].arguments[0], "https://engine.test/public/v1/sites/mori/posts?summary_only=1&limit=12");
  assert.equal(initial.hasMore, true);
  assert.equal(initial.nextCursor, "cur-123");
  assert.equal(initial.totalPosts, 48);

  const page = await fetchBlogPage("mori", { limit: 12, cursor: "cur-123", tag: "徒步", year: 2026, q: "山路" });
  const [pageUrl, pageOpts] = fetch.mock.calls[1].arguments;
  assert.equal(pageUrl, "/api/engine/public/v1/sites/mori/posts?summary_only=1&limit=12&cursor=cur-123&tag=%E5%BE%92%E6%AD%A5&year=2026&q=%E5%B1%B1%E8%B7%AF");
  assert.equal(pageOpts.credentials, "omit");
  assert.equal(page.hasMore, true);
  assert.equal(page.nextCursor, "cur-123");
  assert.equal(page.posts.length, 1);

  fetch.mock.mockImplementationOnce(async () => Response.json({
    site,
    total_posts: 48,
    latest_published_at: post.published_at,
    tags: [{ tag: "徒步", count: 12 }, { tag: "", count: 1 }],
    years: [{ year: 2026, count: 20 }, { year: 1800, count: 1 }],
  }));
  const facets = await fetchBlogFacets("mori");
  assert.equal(facets.totalPosts, 48);
  assert.deepEqual(facets.tags, [{ tag: "徒步", count: 12 }]);
  assert.deepEqual(facets.years, [{ year: 2026, count: 20 }]);

  await assert.rejects(() => fetchBlogPage("../bad", { limit: 12 }));
  assert.equal(await fetchBlogFacets("../bad"), null);
});

test("blogUrl and postUrl separate public routes from studio demo routes", () => {
  assert.equal(blogUrl({ handle: "linyu", title: "Diary", subtitle: "", cover: "coast", sample: true }), "/studio/blog?demo=1");
  assert.equal(postUrl({ handle: "linyu", title: "Diary", subtitle: "", cover: "coast", sample: true }, "the-last-boat"), "/studio/blog?demo=1#read/the-last-boat");
  assert.equal(blogUrl({ handle: "xingyu", title: "Main", subtitle: "", cover: "coast", sample: false }), "/blog/xingyu");
  assert.equal(postUrl({ handle: "xingyu", title: "Main", subtitle: "", cover: "coast", sample: false }, "hello"), "/blog/xingyu/hello");
});

test("demo drafts never publish automatically and expired preview links stop working", t => {
  const values = new Map();
  const fetch=t.mock.method(globalThis,"fetch",async()=>{throw new Error("No network allowed")});
  const before=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  const storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:storage});
  globalThis.window={localStorage:storage};
  t.after(()=>{delete globalThis.window;if(before)Object.defineProperty(globalThis,"localStorage",before);else delete globalThis.localStorage;});
  const id=createDemoDocument("zh",{spaceId:"journal",title:"测试",content:"草稿"});
  const data=readDemo("zh");
  assert.equal(data.posts.some(item=>item.source_document_id===id),false);
  data.links.push({token:"one",document_id:id,expires_at:"2999-01-01",label:"preview"});
  storeDemo(data);
  assert.equal(readDemoPreview("zh","one").content_markdown,"草稿");
  data.links[0].expires_at="2020-01-01";
  storeDemo(data);
  assert.equal(readDemoPreview("zh","one"),null);
  assert.equal(fetch.mock.callCount(),0);
});
