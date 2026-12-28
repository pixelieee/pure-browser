# Changelog

## 0.1.0 (unreleased)

- The code of routines and teaching has this package of its own; it was part of `@pure-browser/cli`. A run is given `admit`,
  two functions, in the place of the limits of the command line.
- Comments on steps: `Teacher.comment` during a lesson, `Routines.comment` afterwards. A run stops at such a step with
  `why: "comment"`. A run that goes on after it, or after a step for the user, counts as one with the part before.
