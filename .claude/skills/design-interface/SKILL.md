---
name: design-interface
description: Improves what people see and use - layout, hierarchy, typography, spacing, responsive behaviour, accessibility, a confusing or crowded screen, a visual redesign - by looking at the running product before and after, not only at its code. Use for any visible change of an interface, for a review of how a screen looks or works, or when it looks generic, dated or inconsistent. Not for logic behind the screen.
argument-hint: "[the screen, and what bothers people about it]"
---
To improve: $ARGUMENTS

`node .ai-kit/interface.mjs` keeps what was seen and compares.

1. **See it first**, running, as somebody who came to get something done. Do its main task once. For each screen that matters, at about 375 and 1280 pixels, and also empty, loading and failed where that exists: `interface.mjs look <address> --view <name>` opens it in an installed browser, measures it and takes the pictures; read them. Behind a sign-in, or after some clicks, use the browser of this session instead: run the text of `interface.mjs measure` in the page, take a picture, `interface.mjs enter <file> --view <name> --shot <picture>`. This has to happen before the first change.
2. **Name the problems by what they cost somebody**, not by taste: what does the eye meet first and is that the point; what is repeated, buried, or asked although it is known; which step could go. Serious findings of the script come first. Three real problems are enough.
3. **Keep who it is.** `interface.mjs identity` shows the colours, fonts and sizes of this project. A change uses its names and components. Another look is a decision of the owner.
4. **Two or three ways that differ in what somebody does or sees first**, one of them removing something. For a new look or a central screen decide with `weigh-options`. If the project has a design skill installed, use one for the direction, not several; what it says about style gives way to 3.
5. **Build the strongest**, with real content and the longest texts it has. Hierarchy comes from size, weight and space before colour and boxes. Leave out what decorates: gradients, cards in cards, icons that repeat the word, big numbers nobody asked for, movement without a meaning. Every control works, has its name, and shows where the keyboard is.
6. **See it again**, the same views, states and widths. `interface.mjs compare` names what is repaired and what is new. A new serious problem is repaired before anything else.
7. **Let somebody judge who does not know which is new**, when it was about more than repairs: `interface.mjs blind <view>` prints the words for one agent that can look at pictures; `judged <file>` keeps the answer. *Old one better*: refine once, or take it back.
8. At most two rounds. Then keep what held in more than this screen, such as a rule for spacing: `remember`.

It cannot be run: `interface.mjs unseen --why`, and say in the report that nobody saw it. Never describe how something looks from its code.

Report: for whom what is better, the two pictures, what the script measured, what a reader said, what nobody has tried, such as real users or a screen reader.
