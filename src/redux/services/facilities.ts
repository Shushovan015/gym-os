import { phpGet } from "@src/Client/phpApi";
export const fetchFacilities = async () => {
  return phpGet("/public/facilities");
};
