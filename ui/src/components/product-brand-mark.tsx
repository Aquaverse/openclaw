import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { inferControlUiPublicAssetPath } from "../app/public-assets.ts";
import { productPublicAssetName } from "../product-branding.ts";
import { productShellPolicy } from "../product-shell-policy.ts";

export function ProductBrandMark(props: { size: number; class?: string; fallback: JSX.Element }) {
  return (
    <Show when={productShellPolicy.useProductBrandMark} fallback={props.fallback}>
      <img
        class={props.class}
        src={inferControlUiPublicAssetPath(productPublicAssetName("favicon.svg"))}
        width={props.size}
        height={props.size}
        alt=""
        aria-hidden="true"
        decoding="async"
      />
    </Show>
  );
}
