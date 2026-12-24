import { phpGet } from "@src/Client/phpApi";
export const fetchTestimonials = async () => {
  const home = await phpGet<{
    testimonials?: unknown[];
  }>("/public/home");
  return home.testimonials ?? [];
};
