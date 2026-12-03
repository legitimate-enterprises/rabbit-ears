package mail

import "time"

// Invite carries the join link at url to the invitee to; inviter is ""
// when no one is named.
func Invite(to, server, inviter, url string) Message {
	subject := "You're invited to " + server
	if inviter != "" {
		subject = inviter + " invited you to " + server
	}
	return Message{To: to, Subject: subject, Heading: subject,
		Text:   server + " is a private media server for movies, shows, music and videos.",
		Button: "Join " + server, URL: url, Paste: true}
}

// Reset mails the link at url that sets a new password within an hour.
func Reset(to, server, url string) Message {
	return Message{To: to, Subject: "Reset your " + server + " password", Heading: "Reset your password",
		Text:   "Someone asked to reset the password for this address on " + server + ". This link expires in 1 hour.",
		Button: "Choose a New Password", URL: url, Paste: true,
		Fine: []string{"If that wasn't you, ignore this email."}}
}

// FriendRequest tells to of sender's request, viewed at url.
func FriendRequest(to, server, sender, url string, expires time.Time) Message {
	return Message{To: to, Subject: sender + " sent you a friend request", Heading: sender + " wants to be friends",
		Text:   "Friends on " + server + " can share playlists and watch together.",
		Button: "View Request", URL: url,
		Fine: []string{"The request expires on " + day(expires) + "."}}
}

// ProfileOffer tells to of sender's offer of profile, viewed at url.
func ProfileOffer(to, sender, profile, url string, expires time.Time) Message {
	return Message{To: to, Subject: sender + " offered to share " + profile + " with your household",
		Heading: "Can " + profile + " join your household?",
		Lead:    "Accepting this request from " + sender + " means " + profile + ":",
		List: []string{"Appears on the login screen in your household",
			"Keeps watch history, playlists, and limits between households",
			"Has a profile and rules you can manage anytime"},
		Button: "View Offer", URL: url,
		Fine: []string{"The offer expires on " + day(expires) + "."}}
}

// Test is what an admin sends to check the settings.
func Test(to, server string) Message {
	return Message{To: to, Subject: "Test email from " + server, Heading: "Email works",
		Text: server + " can send email. Invites, password resets, friend requests and profile offers arrive like this one."}
}

// day is t's UTC date as January 2, 2027.
func day(t time.Time) string { return t.UTC().Format("January 2, 2006") }
