import { phpGet } from "@src/Client/phpApi";
export const fetchContact = async () => {
  return phpGet<{
    content: unknown;
    faqs: unknown[];
  }>("/public/contact");
};
