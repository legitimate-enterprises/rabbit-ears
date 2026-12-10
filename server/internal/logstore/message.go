package logstore

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// Kind is what sort of object a Ref names. The kinds are a closed set that
// log_part checks too.
type Kind string

const (
	Profile     Kind = "profile"
	Household   Kind = "household"
	Device      Kind = "device"
	DeviceLink  Kind = "device_link"
	Library     Kind = "library"
	Session     Kind = "session"
	Task        Kind = "task"
	Conversion  Kind = "conversion"
	SSOProvider Kind = "sso_provider"
	APIKey      Kind = "api_key"
)

var kinds = []Kind{Profile, Household, Device, DeviceLink, Library, Session, Task, Conversion, SSOProvider, APIKey}

// Valid reports whether k is one of the kinds.
func (k Kind) Valid() bool { return slices.Contains(kinds, k) }

// Of is a reference to the object of kind k with id, named name when it was
// logged; name is empty for an object that has none.
func (k Kind) Of(id uid.ID, name string) Ref { return Ref{Kind: k, ID: id, Name: name} }

// Ref names an object in a message.
type Ref struct {
	Kind Kind
	ID   uid.ID
	Name string
}

// Part is a message's text, or with Ref set, a reference.
type Part struct {
	Text string
	Ref  *Ref
}

// Message is a log message of text and references. Only server code makes
// references: whatever else it is built of, user text among it, is text.
type Message []Part

// Msg builds a message: a Ref is a reference, anything else text as
// fmt.Sprint prints it.
func Msg(parts ...any) Message {
	var m Message
	for _, p := range parts {
		if r, ok := p.(Ref); ok {
			m = append(m, Part{Ref: &r})
			continue
		}
		m = m.text(fmt.Sprint(p))
	}
	return m
}

// text appends s, joining it to a text part before it.
func (m Message) text(s string) Message {
	switch {
	case s == "":
		return m
	case len(m) > 0 && m[len(m)-1].Ref == nil:
		m[len(m)-1].Text += s
		return m
	}
	return append(m, Part{Text: s})
}

// String is the message as plain text, each reference by its name, or its
// id when it has none.
func (m Message) String() string {
	var b strings.Builder
	for _, p := range m {
		switch {
		case p.Ref == nil:
			b.WriteString(p.Text)
		case p.Ref.Name != "":
			b.WriteString(p.Ref.Name)
		default:
			b.WriteString(p.Ref.ID.String())
		}
	}
	return b.String()
}

// partsKey is the attribute the Handler takes a Message from.
const partsKey = "logstore.parts"

// Info logs m on l at info level with args as slog takes them.
func (m Message) Info(l *slog.Logger, args ...any) { m.log(l, slog.LevelInfo, args) }

// Warn logs m on l at warn level.
func (m Message) Warn(l *slog.Logger, args ...any) { m.log(l, slog.LevelWarn, args) }

// Error logs m on l at error level.
func (m Message) Error(l *slog.Logger, args ...any) { m.log(l, slog.LevelError, args) }

func (m Message) log(l *slog.Logger, level slog.Level, args []any) {
	l.Log(context.Background(), level, m.String(), append([]any{slog.Any(partsKey, m)}, args...)...)
}

// cleaned is m with secrets removed from its text and names, and control
// characters escaped.
func (m Message) cleaned() Message {
	out := make(Message, len(m))
	for i, p := range m {
		if p.Ref == nil {
			out[i] = Part{Text: oneLine(scrub(p.Text))}
			continue
		}
		r := *p.Ref
		r.Name = oneLine(scrub(r.Name))
		out[i] = Part{Ref: &r}
	}
	return out
}
