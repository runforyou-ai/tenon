// 生成的 queries.ts 与 TanStack Query 一起工作：用 clientgen 的示例客户端（clientgen/internal/example/ts）和真实的 QueryClient 测试。
// 放在 start 中：这里的测试可以用 TanStack Query，类型检查带 DOM。

import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"
import type { Client } from "../../../clientgen/internal/example/ts/api"
import { createQueries } from "../../../clientgen/internal/example/ts/queries"

describe("生成的 queries", () => {
  it("修改成功后用执行修改的 QueryClient 让同一分组的查询失效，createQueries 不用传入 QueryClient", async () => {
    let lists = 0
    const client = {
      article: {
        list: async () => {
          lists++
          return { items: [], page: 1, per_page: 20, total: 0 }
        },
        create: async () => ({ id: "1" }),
      },
    } as unknown as Client
    // 与 api.ts 中在模块里创建 kit 一样：没有 queryClient。
    const queries = createQueries(client)
    const queryClient = new QueryClient()
    const observer = new QueryObserver(queryClient, queries.article.list())
    const unsubscribe = observer.subscribe(() => {})
    await vi.waitFor(() => expect(lists).toBe(1))

    await new MutationObserver(queryClient, queries.article.create()).mutate({} as never)
    await vi.waitFor(() => expect(lists).toBe(2))
    unsubscribe()
  })

  it("设置了 queryClient 时用它失效", async () => {
    const invalidated: unknown[] = []
    const client = { article: { create: async () => ({ id: "1" }) } } as unknown as Client
    const queries = createQueries(client, {
      queryClient: { invalidateQueries: (filters) => invalidated.push(filters.queryKey) },
    })
    await new MutationObserver(new QueryClient(), queries.article.create()).mutate({} as never)
    expect(invalidated).toEqual([["api", "article"]])
  })

  it("自动透传 AbortSignal 且无参调用不错位，cancelQueries 触发 signal.aborted", async () => {
    const listCalls: Array<{ input: unknown; signal?: AbortSignal }> = []
    const pingSignals: Array<AbortSignal | undefined> = []
    const client = {
      ping: async (options?: { signal?: AbortSignal }) => {
        pingSignals.push(options?.signal)
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
        })
      },
      article: {
        list: async (input?: unknown, options?: { signal?: AbortSignal }) => {
          listCalls.push({ input, signal: options?.signal })
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
          })
        },
      },
    } as unknown as Client

    const queries = createQueries(client)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const listOpts = queries.article.list()
    expect(listOpts.queryKey).toEqual(["api", "article", "list"])
    const listObserver = new QueryObserver(queryClient, listOpts)
    const unsubList = listObserver.subscribe(() => {})
    await vi.waitFor(() => expect(listCalls).toHaveLength(1))
    expect(listCalls[0].input).toBeUndefined()
    expect(listCalls[0].signal).toBeInstanceOf(AbortSignal)
    expect(listCalls[0].signal?.aborted).toBe(false)

    const pingOpts = queries.ping()
    expect(pingOpts.queryKey).toEqual(["api", "ping"])
    const pingObserver = new QueryObserver(queryClient, pingOpts)
    const unsubPing = pingObserver.subscribe(() => {})
    await vi.waitFor(() => expect(pingSignals).toHaveLength(1))
    expect(pingSignals[0]).toBeInstanceOf(AbortSignal)
    expect(pingSignals[0]?.aborted).toBe(false)

    await queryClient.cancelQueries()
    expect(listCalls[0].signal?.aborted).toBe(true)
    expect(pingSignals[0]?.aborted).toBe(true)

    unsubList()
    unsubPing()
  })
})
