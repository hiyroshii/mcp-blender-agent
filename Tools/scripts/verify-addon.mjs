import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer, createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

assert(existsSync(process.env.BLENDER_BIN), "Set BLENDER_BIN to Blender executable");
const host = "127.0.0.1";
const probe = createServer().listen(0, host);
await once(probe, "listening");
const port = probe.address().port;
await new Promise(done => probe.close(done));
const dir = mkdtempSync(join(tmpdir(), "addon16-"));
const token = join(dir, "token");
const env = { ...process.env, BLENDER_HOST: host, BLENDER_PORT: String(port),
  BLENDER_AGENT_PORT: String(port), BLENDER_AGENT_TOKEN_FILE: token,
  BLENDER_AGENT_TOKEN: "", BLENDER_AGENT_MCP_TRANSPORT: "stdio",
  BLENDER_AGENT_TOOL_PROFILE: "complete", BLENDER_AGENT_ALLOW_EXEC_PYTHON: "0" };
const code = [
  "import sys, zipfile, pathlib, os",
  "root = pathlib.Path(os.environ['VERIFY_ROOT'])",
  "with zipfile.ZipFile('assets/BlenderAgent.zip') as z:",
  "    assert z.testzip() is None",
  "    for n in z.namelist():",
  "        assert n.startswith('BlenderAgent/') and (root/n).resolve().is_relative_to(root/'BlenderAgent')",
  "        assert '__pycache__' not in n and not n.endswith('.pyc')",
  "    z.extractall(root)",
  "src = pathlib.Path('../BlenderAgent')",
  "def files(p): return {f.relative_to(p): f.read_bytes() for f in p.rglob('*.py')}",
  "assert files(src) == files(root/'BlenderAgent')",
  "sys.path.insert(0, str(root))",
  "import BlenderAgent",
  "assert pathlib.Path(BlenderAgent.__file__).parent == root/'BlenderAgent'",
  "BlenderAgent.serve_blocking()"
].join("\n");
const client = new Client({name:"addon-check", version:"1.0.0"});
const child = spawn(env.BLENDER_BIN, ["--factory-startup","--background","--python-exit-code","1","--python-expr",code],
  {env:{...env,VERIFY_ROOT:dir},stdio:"inherit"});
const closed = new Promise(done => child.once("close",done));
try {
  await once(child,"spawn");
  for (let i=0; ; i++) {
    assert(i<150 && child.exitCode===null, "Blender startup failed");
    await delay(200);
    if (!existsSync(token)) continue;
    const socket = createConnection(port,host);
    const ok = await once(socket,"connect").then(()=>true,()=>false);
    socket.destroy();
    if (ok) break;
  }
  await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve("dist/index.js")],env}));
  const {tools} = await client.listTools();
  console.log("Tools",tools.length);
  assert(tools.length>200);
  async function call(name,args={}) {
    const result = await client.callTool({name,arguments:args});
    assert(!result.isError,JSON.stringify(result.content).slice(0,500));
    console.log(name,"OK");
  }
  await call("server_status");
  await call("object_create",{type:"SPHERE",name:"F16",location:[3,0,0]});
  const outputPath = join(dir,"preview.png");
  await call("vision_render_preview",{objectNames:["F16"],outputPath,resolution:128,samples:2});
  const png = readFileSync(outputPath);
  assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16),128);
  assert.equal(png.readUInt32BE(20),128);
  console.log("PNG verified",png.length);
} finally {
  await client.close().catch(()=>{});
  if (child.exitCode===null) child.kill();
  await closed;
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}