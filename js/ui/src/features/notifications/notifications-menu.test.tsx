import { createMemoryHistory, createRootRoute } from "@tanstack/react-router"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AppRoot, createApp } from "../../app/app"
import { UIProvider } from "../../theme/provider"
import { NotificationsMenu } from "./notifications-menu"

describe("NotificationsMenu", () => {
  it("铃铛按钮外层 Indicator 使用 inline-flex 且按钮尺寸为 32px", async () => {
    const rootRoute = createRootRoute({
      component: () => (
        <NotificationsMenu
          source={{
            list: async () => [],
            markRead: async () => undefined,
            markAllRead: async () => undefined,
          }}
        />
      ),
    })
    const app = createApp({
      id: "notifications-menu-test",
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

    expect(html).toContain("display:inline-flex")
    expect(html).toContain("--ai-size:calc(2rem * var(--mantine-scale))")
  })
})
