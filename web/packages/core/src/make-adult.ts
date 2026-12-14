/** What an admin or adult says when making a kid an adult. */
export const makeAdultCopy = (name: string) => ({
  action: "Make adult",
  title: `Make ${name} an adult?`,
  warning:
    `This can't be undone. ${name}'s age and rating limits go away: they can see all content ` +
    `and manage the household's kids. They leave any other household they're in, keep their ` +
    `watch history, and join with a code like any adult you add.`,
});
