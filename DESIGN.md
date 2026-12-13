# Interview studio

Use charcoal-blue surfaces and a muted lilac accent for the primary action and selected controls.
The light theme uses the same hierarchy with pale gray surfaces and dark violet accents.
The Google sign-in screen, daily challenge and interview dashboard share a Toronto skyline at sunset.
Keep the cat and tower visible to the right of the copy on desktop and move the scene below the controls on phones.
Use the folded A in the header and the rotating ASCII version during setup.
Select the ASCII mark to pause or resume rotation.
Reduced motion shows its front face.
The workbench uses the folded A as its home control.
Use Keyline's duotone icons for studio controls and a distinct pixel illustration and topic color for each exercise.
The AI coach uses the same cat motif.
Add shared interactive components from shadcn/ui to `web/src/components/ui` and use the studio theme tokens for their colors.

The studio bundles Bricolage Grotesque locally, using heavier weights for headings and exercise titles and regular weight for reading.
An unfinished interview replaces the daily challenge at the top of the library.
Place search and stack filters above a grid of three, two or one column as space allows.
Keep the topic, exercise name, description, stack and duration in that order.
Filtering preserves the daily challenge.
Exercise arrows shift on hover or keyboard focus when motion is enabled.
The grid briefly fades and slides into place when its visible results change.
When the last workspace fills, keep briefs readable and make it clear when another workspace becomes available.

Keep **Recent attempts** in the header and show saved interviews below the library when the controller is available.
Each history entry leads with the exercise name and places the stack on the left and status on the right of the second line.
In unfinished entries, align the quiet **Stop** action with the title at the right edge.
The creation time and replay seed are available in the entry tooltip.
The exercise brief and its start or resume action share one screen.
The interview opens with Question on the left, Editor in the center, and AI Assistant on the right.
Each pane has its own tab strip, and tabs can move between panes.
Use the studio accent for the selected underline, the insertion line when docking a tab, and the divider under the pointer or keyboard focus.
Dividers follow the pointer directly.
Below 720 pixels, show one full-width view with a switcher for all six tabs.
The workbench underline follows the selected view within its pane, and menus and dialogs ease into place when opened.
The system’s reduced-motion setting removes this movement.
Use status text alongside color and keep a visible keyboard focus indicator.
