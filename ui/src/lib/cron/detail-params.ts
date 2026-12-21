import { productShellPolicy } from "../../product-shell-policy.ts";

export function cronDetailParams(id: string) {
  return productShellPolicy.userAutomationsOnly ? { id, userJobsOnly: true } : { id };
}
