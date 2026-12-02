// Package push 向 App 或浏览器发送推送通知（iOS、Android、HarmonyOS、Web）。
//
// 设备由服务端登记：App 或浏览器登录后把推送标识（或 Web Push 订阅 JSON）交给应用的接口，接口调用 Register，
// 把设备记在当前主体名下，同时记下所用的凭据。设备归谁由服务端决定，设备只能登记在当前主体名下；
// 退出登录、关闭订阅或撤销凭据时用 Unregister、UnregisterToken 等函数删除设备，这台设备的推送随之停止。
//
// 发送分两步，与 webhook 相同。Send 在业务事务中发布推送任务，事务提交后才会推送；
// worker 用 Deliverer 处理任务：查出收件人的设备，按平台分批交给 Provider：
//
//	err := push.Send(ctx, tx, push.Message{Title: "文章已发布", Body: title, Data: map[string]string{"article_id": id}}, author)
//
//	provider, err := aliyun.New(cfg.Push, nil)
//	push.NewDeliverer(db, provider, push.Options{}).Handle(w)
//
// Provider 对接具体的推送服务。push/aliyun 对接阿里云移动推送，国内经各手机厂商的通道送达，
// 海外经 FCM 和 APNs 送达；push/webpush 按 RFC 8291/8292 直接推送到浏览器；
// 多平台同时启用时用 ByPlatform 按平台分发；推送服务报告失效的 token 时通过 InvalidTokensError 自动清理；
// push/pushtest 记录推送，用于测试。
package push
