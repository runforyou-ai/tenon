import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { build, createServer } from "vite"
import { describe, expect, it, vi } from "vitest"
import { PWA_NAVIGATE_EVENT, pwaPlugin, serviceWorkerSource } from "./pwa.js"
import * as vite from "./vite.js"

describe("pwaPlugin", () => {
  it("构建时生成带 base 作用域的 manifest.webmanifest 与不拦截 fetch 的 sw.js，并注入环境变量", async () => {
    const root = await mkdtemp(join(tmpdir(), "tenon-pwa-"))
    await writeFile(join(root, "index.html"), '<script type="module" src="/main.js"></script>')
    await writeFile(
      join(root, "main.js"),
      [
        "console.log(JSON.stringify({",
        "  manifest: import.meta.env.TENON_PWA_MANIFEST_URL,",
        "  sw: import.meta.env.TENON_PWA_SW_URL,",
        "  scope: import.meta.env.TENON_PWA_SCOPE,",
        "  theme: import.meta.env.TENON_PWA_THEME_COLOR,",
        "  apple: import.meta.env.TENON_PWA_APPLE_ICON,",
        "}))",
      ].join("\n"),
    )

    await build({
      root,
      base: "/app/",
      logLevel: "silent",
      plugins: [
        pwaPlugin({
          name: "Agent Desk",
          shortName: "Desk",
          themeColor: "#1f2937",
          icons: [
            { src: "icons/icon-192.png", sizes: "192x192" },
            { src: "/shared/maskable.png", sizes: "512x512", purpose: "maskable" },
            { src: "icons/logo.svg", sizes: "any" },
          ],
        }),
      ],
    })

    const manifest = JSON.parse(await readFile(join(root, "dist", "manifest.webmanifest"), "utf8"))
    expect(manifest).toEqual({
      id: "/app/",
      name: "Agent Desk",
      short_name: "Desk",
      start_url: "/app/",
      scope: "/app/",
      display: "standalone",
      theme_color: "#1f2937",
      icons: [
        { src: "/app/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/shared/maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        { src: "/app/icons/logo.svg", sizes: "any", type: "image/svg+xml" },
      ],
    })

    const sw = await readFile(join(root, "dist", "sw.js"), "utf8")
    expect(sw).toContain(PWA_NAVIGATE_EVENT)
    expect(sw).toContain('"/app/"')
    expect(sw).not.toContain('"fetch"')
    expect(sw).not.toContain("'fetch'")

    const html = await readFile(join(root, "dist", "index.html"), "utf8")
    const script = html.match(/src="\/app\/(assets\/[^"]+\.js)"/)?.[1]
    const code = await readFile(join(root, "dist", script ?? ""), "utf8")
    expect(code).toContain("/app/manifest.webmanifest")
    expect(code).toContain("/app/sw.js")
    expect(code).toContain("#1f2937")
    expect(code).toContain("/app/icons/icon-192.png")
  })

  it("serviceWorker 为 false 时不生成 sw.js 且清空 TENON_PWA_SW_URL", async () => {
    const root = await mkdtemp(join(tmpdir(), "tenon-pwa-nosw-"))
    await writeFile(join(root, "index.html"), '<script type="module" src="/main.js"></script>')
    await writeFile(join(root, "main.js"), "console.log(import.meta.env.TENON_PWA_SW_URL)\n")

    await build({
      root,
      base: "/admin/",
      logLevel: "silent",
      plugins: [pwaPlugin({ name: "Admin", serviceWorker: false })],
    })

    await expect(stat(join(root, "dist", "manifest.webmanifest"))).resolves.toBeTruthy()
    await expect(stat(join(root, "dist", "sw.js"))).rejects.toThrow()
    const html = await readFile(join(root, "dist", "index.html"), "utf8")
    const script = html.match(/src="\/admin\/(assets\/[^"]+\.js)"/)?.[1]
    const code = await readFile(join(root, "dist", script ?? ""), "utf8")
    expect(code).not.toContain("/admin/sw.js")
  })

  it("开发中间件按正确 Content-Type 与 no-cache 返回清单与 sw.js", async () => {
    const root = await mkdtemp(join(tmpdir(), "tenon-pwa-dev-"))
    const server = await createServer({
      root,
      base: "/app/",
      logLevel: "silent",
      server: { middlewareMode: true },
      plugins: [pwaPlugin({ name: "Desk" })],
    })
    const httpServer = createHttpServer(server.middlewares)
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()))
    try {
      const { port } = httpServer.address() as AddressInfo
      const base = `http://127.0.0.1:${port}`

      const manifestRes = await fetch(`${base}/app/manifest.webmanifest?v=1`)
      expect(manifestRes.status).toBe(200)
      expect(manifestRes.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8")
      expect(manifestRes.headers.get("cache-control")).toBe("no-cache")
      expect((await manifestRes.json()).name).toBe("Desk")

      const swRes = await fetch(`${base}/app/sw.js`)
      expect(swRes.status).toBe(200)
      expect(swRes.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
      expect(swRes.headers.get("cache-control")).toBe("no-cache")
      expect(await swRes.text()).toBe(serviceWorkerSource("/app/"))

      const headRes = await fetch(`${base}/app/sw.js`, { method: "HEAD" })
      expect(headRes.status).toBe(200)
      expect(await headRes.text()).toBe("")
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
      await server.close()
    }
  })

  it("为宿主构建（TENON_RENDER=csr）时 tenon() 自动跳过 PWA 插件", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tenon-pwa-host-"))
    await writeFile(join(dir, "package.json"), JSON.stringify({ tenon: { base: "/app/" } }))
    const prevCwd = process.cwd()
    process.chdir(dir)
    try {
      vi.stubEnv("TENON_RENDER", "csr")
      const plugins = vite.tenon({ pwa: { name: "Desk" } }).flat()
      expect(plugins.some((p) => p && typeof p === "object" && "name" in p && p.name === "tenon:pwa")).toBe(false)
      vi.unstubAllEnvs()
      const browserPlugins = vite.tenon({ pwa: { name: "Desk" } }).flat()
      expect(browserPlugins.some((p) => p && typeof p === "object" && "name" in p && p.name === "tenon:pwa")).toBe(true)
    } finally {
      vi.unstubAllEnvs()
      process.chdir(prevCwd)
    }
  })

  it("缺少 name 或 scope 非 / 开头时抛出清晰错误", () => {
    expect(() => pwaPlugin({ name: "  " })).toThrow("pwa.name is required")
    expect(() => pwaPlugin({ name: "Desk", scope: "app/" })).toThrow("pwa.scope must start with /")
  })

  it("serviceWorkerSource 生成的脚本包含 push 推送展示且默认不包含 fetch 缓存监听器", () => {
    const sw = serviceWorkerSource("/app/")
    expect(sw).toContain('self.addEventListener("push"')
    expect(sw).toContain("self.registration.showNotification")
    expect(sw).toContain('self.addEventListener("notificationclick"')
    expect(sw).not.toContain('addEventListener("fetch"')
  })

  it("启用 offlineFallback 时仅拦截导航失败请求并返回转义后的无脚本离线 HTML", () => {
    const sw = serviceWorkerSource("/app/", {
      name: 'Desk <"Test">',
      lang: "zh-CN",
      offlineFallback: {
        message: "请检查网络 & 重试",
        retryLabel: "刷新",
      },
    })
    expect(sw).toContain('addEventListener("fetch"')
    expect(sw).toContain('event.request.mode !== "navigate"')
    expect(sw).toContain("status: 503")
    expect(sw).toContain("Desk &lt;&quot;Test&quot;&gt;")
    expect(sw).toContain("请检查网络 &amp; 重试")
    expect(sw).toContain("刷新")
    expect(sw).not.toContain("<script")
  })

  it("支持 launchHandler、shortcuts、themeColorDark 与 offlineFallback 构建输出", async () => {
    const root = await mkdtemp(join(tmpdir(), "tenon-pwa-enhanced-"))
    await writeFile(join(root, "index.html"), '<script type="module" src="/main.js"></script>')
    await writeFile(join(root, "main.js"), "console.log(import.meta.env.TENON_PWA_THEME_COLOR_DARK)\n")

    await build({
      root,
      base: "/app/",
      logLevel: "silent",
      plugins: [
        pwaPlugin({
          name: "Desk",
          themeColor: "#f8f9fb",
          themeColorDark: "#14161b",
          launchHandler: { clientMode: ["focus-existing", "auto"] },
          shortcuts: [
            {
              name: "收件箱",
              shortName: "收件箱",
              url: "?go=inbox",
              icons: [{ src: "icons/icon-192.png", sizes: "192x192" }],
            },
          ],
          offlineFallback: true,
        }),
      ],
    })

    const manifest = JSON.parse(await readFile(join(root, "dist", "manifest.webmanifest"), "utf8"))
    expect(manifest.launch_handler).toEqual({ client_mode: ["focus-existing", "auto"] })
    expect(manifest.shortcuts).toEqual([
      {
        name: "收件箱",
        short_name: "收件箱",
        url: "/app/?go=inbox",
        icons: [{ src: "/app/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ])

    const sw = await readFile(join(root, "dist", "sw.js"), "utf8")
    expect(sw).toContain('event.request.mode !== "navigate"')

    const html = await readFile(join(root, "dist", "index.html"), "utf8")
    const script = html.match(/src="\/app\/(assets\/[^"]+\.js)"/)?.[1]
    const code = await readFile(join(root, "dist", script ?? ""), "utf8")
    expect(code).toContain("#14161b")
  })

  it("Node 可以直接导入 pwa.js", () => {
    const file = fileURLToPath(new URL("./pwa.js", import.meta.url))
    const r = spawnSync(
      "node",
      ["--input-type=module", "-e", `const m = await import(${JSON.stringify(file)}); console.log(typeof m.pwaPlugin)`],
      { encoding: "utf8" },
    )
    expect(r.stderr).toBe("")
    expect(r.stdout.trim()).toBe("function")
  })
})
