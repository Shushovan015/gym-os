import { phpGet } from "@src/Client/phpApi";
export const fetchTrainers = async () => {
  return phpGet("/public/trainers");
};
