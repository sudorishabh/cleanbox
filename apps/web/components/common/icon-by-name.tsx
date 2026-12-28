import { createElement } from "react";
import type { LucideProps } from "lucide-react";
import { getIcon } from "@/lib/categories";

/** Renders a registry icon by name (category icons are stored as names). */
export function IconByName({ name, ...props }: LucideProps & { name: string }) {
  return createElement(getIcon(name), props);
}
