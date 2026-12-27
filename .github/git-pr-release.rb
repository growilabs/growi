# frozen_string_literal: true

# Runs git-pr-release, passing over the merged pull requests that the GitHub API
# answers with 404. Every other error still fails the run.
# git-pr-release stays because it merges into the existing body of the release
# pull request, which keeps the lines maintainers added by hand.
# The override below depends on the pinned version's internals.
gem 'git-pr-release', '2.7.1'
require 'git/pr/release'

module SkipMissingPullRequests
  def fetch_merged_pr_numbers_from_git_remote
    super.reject do |number|
      client.pull_request(repository, number)
      false
    rescue Octokit::NotFound
      puts "::warning::Skipped pull request ##{number}: the GitHub API returns 404 for it. " \
        'Check that the description of the release pull request mentions it.'
      true
    end
  end
end

Git::Pr::Release::CLI.prepend(SkipMissingPullRequests)
Git::Pr::Release::CLI.start
