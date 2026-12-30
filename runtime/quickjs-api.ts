/**
 * Entry point for bundles executed by the embedded QuickJS runtime.
 * The C host registers __hollowNative and __hollowHost before evaluating
 * the bundle; host-quickjs.ts adapts them to the shared runtime.
 */
import "./host-quickjs";
export * from "./api";
export { getHollowHost } from "./host";
export type { HollowHost, HollowNative } from "./host";
