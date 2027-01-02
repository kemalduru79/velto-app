export function createServerSupabaseClient() {
  if (!globalThis.__step237RpcClient) throw Error("Missing isolated test adapter");
  return globalThis.__step237RpcClient;
}
