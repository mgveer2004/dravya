import { useLocalSearchParams } from "expo-router";
import { ProductDetailScreen } from "../../../features/products/product-detail-screen";

function oneParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default function ProductDetailRoute() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  return <ProductDetailScreen id={oneParam(params.id)} />;
}
