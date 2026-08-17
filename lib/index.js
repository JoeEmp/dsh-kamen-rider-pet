/**
 * dsh-plugin-desktop-pet — host half.
 *
 * 纯客户端插件：本半区只占一个 Loader 行位（desktop-pet），不提供任何
 * host 服务。全部逻辑在浏览器半区（lib/client.js，见 src/client/），
 * 经 exports["./client"] 由 dsh-client-modules 提供。
 */
export const name = 'desktop-pet'
export const inject = []

export function apply() {
  // intentionally empty: the client half owns the whole plugin
}
