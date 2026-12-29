import { loadUser, saveUser } from '../worker/wasm.ts';

export {
  createUserSchema,
  type User,
  updateUserSchema,
  userSchema,
} from '../schemas/users.ts';

import { type User, userSchema } from '../schemas/users.ts';
export type UserStore = Readonly<{
  get: (ownerId: string) => Promise<User | null>;
  create: (user: User) => Promise<boolean>;
  update: (user: User, expectedVersion: number) => Promise<boolean>;
}>;
export const createD1UserStore = (db: D1Database): UserStore => ({
  get: async (owner) => {
    const user = await loadUser(db, owner);
    return user === null ? null : userSchema.parse(user);
  },
  create: (user) => saveUser(db, user),
  update: (user, version) => saveUser(db, user, version),
});
