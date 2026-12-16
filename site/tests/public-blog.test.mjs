import assert from "node:assert/strict";
import test from "node:test";
import { loadBlog, readEntry } from "../features/islands/publication.ts";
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
  assert.equal(path,"https://engine.test/public/v1/sites/Mori/posts");
  assert.equal(opts.cache,"no-store");
  assert.equal(blog.title,"海港");
  assert.equal("tenant_id" in blog,false);
  assert.deepEqual(blog.posts.map(p=>p.slug),[post.slug,"notes"]);
  const {image,...entry} = blog.posts[0];
  assert.match(image,/^\/images\//);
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
