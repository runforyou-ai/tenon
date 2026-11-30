package realtimetest_test

import (
	"testing"

	"github.com/runforyou-ai/tenon/realtime"
	"github.com/runforyou-ai/tenon/realtime/realtimetest"
)

func TestPresence(t *testing.T) {
	realtimetest.TestPresenceStore(t, func(*testing.T) realtime.PresenceStore { return realtimetest.NewPresence() })
}
