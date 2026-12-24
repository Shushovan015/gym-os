import { phpGet } from "@src/Client/phpApi";
export const fetchFooter = async <T = unknown>(): Promise<T | null> => {
  return (
    await phpGet<{
      content: T | null;
    }>("/public/footer")
  ).content;
};
