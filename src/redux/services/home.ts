import { phpGet } from "@src/Client/phpApi";
export const fetchHome = async () => {
  return phpGet("/public/home");
};
