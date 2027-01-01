import type { ComponentProps } from "react";
import { useFake } from "./fake";

export const useParams = () => useFake().params;
export const useLocation = () => ({ pathname: "/page", searchStr: "", hash: "" });
const navigate = async () => {};
export const useBlocker = () => {};
export const useNavigate = () => navigate;

export const Link = ({ to, children, className }: ComponentProps<"a"> & { to: string }) => (
  <a href={to} className={className}>
    {children}
  </a>
);
