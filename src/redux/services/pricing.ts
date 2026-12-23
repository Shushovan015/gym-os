import { phpGet } from "@src/Client/phpApi";
export const fetchPricing = async () => {
  return phpGet("/public/pricing");
};
