import { createMemoryHistory, createRootRoute } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AppRoot, createApp } from "../app/app"
import { UIProvider } from "../theme/provider"
import { UserMenu } from "./user-menu"

describe("UserMenu", () => {
  it("触发按钮使用 .tn-avatar 且头像尺寸统一为 32px", async () => {
    const rootRoute = createRootRoute({
      component: () => <UserMenu name="管理员" email="admin@example.com" />,
    })
    const app = createApp({
      id: "user-menu-test",
      routeTree: rootRoute,
      router: { history: createMemoryHistory({ initialEntries: ["/"] }) },
    })
    await app.router.load()
    const html = renderToStaticMarkup(
      <UIProvider env="test">
        <AppRoot app={app} />
      </UIProvider>,
    )
    app.dispose()

    expect(html).toContain("tn-avatar")
    expect(html).toContain("--avatar-size:calc(2rem * var(--mantine-scale))")
  })

  it("inline 模式下启用 fontScaleKey 时渲染字号三段切换", async () => {
    const rootRoute = createRootRoute({
      component: () => <UserMenu name="客服" email="agent@example.com" mode="inline" />,
    })
    const app = createApp({
      id: "user-menu-font-scale-test",
      routeTree: rootRoute,
      router: { history: createMemoryHistory({ initialEntries: ["/"] }) },
    })
    await app.router.load()
    const html = renderToStaticMarkup(
      <UIProvider env="test" fontScaleKey="app:font-scale">
        <AppRoot app={app} />
      </UIProvider>,
    )
    app.dispose()

    expect(html).toContain("字号")
    expect(html).toContain("标准")
    expect(html).toContain("较大")
  })
})
