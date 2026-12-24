import { phpGet } from "@src/Client/phpApi";
export const fetchProShop = async () => {
  return phpGet("/public/shop");
};
