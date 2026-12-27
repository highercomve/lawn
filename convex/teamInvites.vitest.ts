/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

test("team owners can invite new members and identify existing members", async () => {
  const t = convexTest(schema, modules);
  const teamId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
    });

    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "owner",
      userEmail: "owner@example.com",
      userName: "Owner",
      role: "owner",
    });

    return teamId;
  });

  const owner = t.withIdentity({
    subject: "owner",
    email: "owner@example.com",
    name: "Owner",
  });

  const token = await owner.mutation(api.teams.inviteMember, {
    teamId,
    email: "invitee@example.com",
    role: "member",
  });

  expect(token).toMatch(/^[A-Za-z0-9]{32}$/);
  expect(await owner.query(api.teams.getInvites, { teamId })).toMatchObject([
    {
      email: "invitee@example.com",
      invitedByName: "Owner",
      role: "member",
      token,
    },
  ]);

  await expect(
    owner.mutation(api.teams.inviteMember, {
      teamId,
      email: " OWNER@example.com ",
      role: "member",
    }),
  ).rejects.toMatchObject({
    data: "This person is already a member of this team.",
  });
});

test("malformed invite email is rejected", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner", email: "owner@example.com" });
  const { teamId } = await owner.mutation(api.teams.create, { name: "Garden" });
  for (const email of ["", "missing-domain", "a@b..test"]) {
    await expect(
      owner.mutation(api.teams.inviteMember, { teamId, email, role: "member" }),
    ).rejects.toThrow("Enter a valid email address");
  }
});

test("an identity without an email cannot accept a legacy empty invite", async () => {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "owner" });
  const { teamId } = await owner.mutation(api.teams.create, { name: "Garden" });
  await t.run((ctx) =>
    ctx.db.insert("teamInvites", {
      teamId,
      email: "",
      role: "member",
      token: "legacy",
      invitedByClerkId: "owner",
      invitedByName: "Owner",
      expiresAt: Date.now() + 10_000,
    }),
  );
  await expect(
    t.withIdentity({ subject: "invitee" }).mutation(api.teams.acceptInvite, { token: "legacy" }),
  ).rejects.toThrow("An email address is required");
});
