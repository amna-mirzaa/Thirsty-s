# Staff guide: books and tickets

The app runs in any web browser: the counter PC, a tablet, or a phone. Each
person signs in with their own account.

## Words used on screen

- **Book**: one physical pack of tickets, named by game number and book (pack)
  number, for example `1590-0311020`.
- **Next ticket**: the number of the next ticket to sell from that book. A new
  book is at 1. If tickets 1 to 12 are sold, next ticket is 13. A sold-out
  50-ticket book is at 51.
- **Left**: tickets still in the book (ticket count + 1 − next ticket).
- **Last official count**: the date of the last finalized daily closing.

## Books screen (everyone)

Shows every book on display with its price, next ticket and tickets left,
the books waiting in the back, and recently ended books. The owner also sees
dollar value left. Cashiers see ticket numbers only.

## Adding a book (owner)

1. Books → **+ Add book**.
2. Tap the ticket price. The usual tickets per book fills in automatically;
   type a different number only if this game's pack is different.
3. Enter the game number and book (pack) number from the pack.
4. Leave **Put on display now** ticked to start selling it at ticket 1, or
   untick it to keep it "in back" and put it out later.

The app refuses a book that is already in the system, and a double tap on
**Add book** never creates two books.

## Ending or replacing a book (owner)

Open the book from the Books screen, then choose what happened:

| Choice | Use when | What is recorded |
| --- | --- | --- |
| Sold out | Every ticket is sold | Next ticket = count + 1, nothing unused |
| Replace with a new book | Putting a new pack in its place | Old book's final next ticket and unused tickets; new book starts at 1 with zero sales |
| Close | Stop selling (game ended, etc.) | Final next ticket, unused tickets, reason |
| Discard | Pack damaged or unsellable | Same as Close |
| Return to lottery | Sent back | Same as Close |

Enter the **next ticket to sell** in the book as it is now. Before saving, the
screen shows how many tickets were sold since the last official count and how
many are unused. Unused tickets are never counted as sales. Tickets sold since
the last count appear on the next daily closing.

Ending a book is permanent and needs the "I checked the book" box ticked. The
book's full history stays on its page.
