const user = { fullName: "Ana" };
export const useUser = () => ({ user, isLoaded: true });
export const useAuth = () => ({ isLoaded: true, userId: "ana" });
export const useClerk = () => ({});
export const UserButton = Object.assign(() => null, {
  MenuItems: () => null,
  Action: () => null,
  Link: () => null,
});
