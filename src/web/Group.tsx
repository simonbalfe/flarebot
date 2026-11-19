import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { api, type BotSummary, type GroupSummary } from "./api";
import { Avatar, type MentionOption } from "./Avatar";
import { Composer } from "./Composer";
import { formatClock } from "./format";
import { useIsMobile } from "./mobile";
import { groupQuery, keys, showError } from "./queries";
import { BotBubble, MyBubble, Thinking } from "./Transcript";

const timeGapMs = 5 * 60 * 1000;
const systemSender = "system";
const removedBot = "Removed Bot";

interface Member {
  bot: BotSummary;
  index: number;
}

function membersOf(memberIds: string[], bots: BotSummary[]): Member[] {
  return memberIds.flatMap((id) => {
    const index = bots.findIndex((bot) => bot.id === id);
    const bot = bots[index];
    return bot === undefined ? [] : [{ bot, index }];
  });
}

export function GroupAvatars({ memberIds, bots }: { memberIds: string[]; bots: BotSummary[] }) {
  const shown = membersOf(memberIds, bots).slice(0, 2);
  return (
    <span className="relative block size-8 shrink-0">
      {shown.map((member, position) => (
        <span key={member.bot.id} className={position === 0 ? "absolute top-0 left-0" : "absolute right-0 bottom-0"}>
          <Avatar index={member.index} size={20} />
        </span>
      ))}
    </span>
  );
}

export function GroupPane({ group, bots }: { group: GroupSummary; bots: BotSummary[] }) {
  const mobile = useIsMobile();
  const queries = useQueryClient();
  const view = useQuery(groupQuery(group.id)).data ?? null;
  const [pending, setPending] = useState<string | null>(null);
  const members = membersOf(group.memberIds, bots);
  const typing = members.filter((member) => view?.typingIds.includes(member.bot.id));
  const mentions: MentionOption[] = [...members.map((member) => ({ name: member.bot.name, index: member.index })), { name: "everyone", index: null }];

  const load = () => queries.invalidateQueries({ queryKey: keys.group(group.id) });

  const send = async (text: string): Promise<boolean> => {
    setPending(text);
    try {
      await api.sendGroup(group.id, text);
      await load();
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setPending(null);
    }
  };

  const stop = async () => {
    try {
      await api.stopGroup(group.id);
    } catch (error) {
      showError(error);
    }
  };

  let previousAt = 0;
  return (
    <>
      <Conversation key={group.id}>
        <ConversationContent>
          {view?.messages.map((message) => {
            const showTime = message.at - previousAt > timeGapMs;
            previousAt = message.at;
            const sender = members.find((member) => member.bot.id === message.senderId);
            return (
              <div key={message.id} className="contents">
                {showTime ? <div className="py-1 text-center text-xs leading-4 text-fb-time">{formatClock(message.at)}</div> : null}
                {message.senderId === null ? (
                  <MyBubble text={message.text} mentions={mentions} />
                ) : message.senderId === systemSender ? (
                  <div className="fb-caption py-1 text-center text-fb-time">{message.text}</div>
                ) : (
                  <>
                    <div className="fb-caption mt-1 flex items-center gap-1.5 text-fb-preview">
                      {sender === undefined ? null : <Avatar index={sender.index} size={16} />}
                      {sender === undefined ? removedBot : sender.bot.name}
                    </div>
                    <BotBubble text={message.text} />
                  </>
                )}
              </div>
            );
          })}
          {pending === null ? null : <MyBubble text={pending} mentions={mentions} />}
          {typing.map((member) => <Thinking key={member.bot.id} index={member.index} />)}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      <Composer key={group.id} name={group.name} busy={typing.length > 0} autoFocus={!mobile} mentions={mentions} onSend={send} onStop={() => void stop()} />
    </>
  );
}
